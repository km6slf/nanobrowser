// The MCP bridge's sessions. Each outside client the bridge program connects works in its own conversation, opened
// by the RunManager at the client's first call: a task in Recent tasks named for the client, in Ask mode, with a layer
// session made like an agent session (the hand-over policy, the defused page-content boundary, the blocked sites) but
// without the `human` or `files` capability. A write the permission policy asks about becomes a card in that
// conversation's panel; while it waits, the call's deadline is extended and the program is told. Stop in the panel
// ends the client's pending calls.
import { TOOL_SPECS, argsJsonSchema, isReadOnly, toolSpec } from '@src/browser-control';
import type { Result, ScreenshotData, Session } from '@src/browser-control';
import type { OutsideHooks } from '../run-manager';
import { BRIDGE_MAX_DEADLINE_MS, BRIDGE_MAX_PROMPT } from './protocol';
import type { BridgeTool, ExtensionMessage, ProgramMessage, ResultContent, TranscriptEntry } from './protocol';
import type { BridgeClient } from '@src/store/bridge';

/**
 * The tools outside clients may call: the catalogue without `ask_user` (the client asks its own user) and `upload`
 * (no `files` capability).
 */
export const BRIDGE_TOOLS: readonly string[] = [
  'tabs',
  'navigate',
  'snapshot',
  'find',
  'read',
  'screenshot',
  'wait',
  'click',
  'set',
  'fill_form',
  'type',
  'press',
  'hover',
  'scroll',
  'handle_dialog',
];

/** The tool list sent to the bridge program, from the layer's own catalogue. */
export function bridgeTools(): BridgeTool[] {
  return TOOL_SPECS.filter(spec => spec.available && BRIDGE_TOOLS.includes(spec.name)).map(spec => ({
    name: spec.name,
    description: spec.description,
    inputSchema: argsJsonSchema(spec),
    readOnly: spec.readOnly === true,
  }));
}

/** A layer result as the bridge sends it: the text the layer rendered for a model, and a screenshot's image. */
export function resultMessage(id: string, tool: string, result: Result): ExtensionMessage {
  if (!result.ok) {
    return {
      type: 'result',
      id,
      ok: false,
      error: { code: result.error?.code ?? 'ERROR', message: result.text || result.error?.message || 'failed' },
    };
  }
  const content: ResultContent[] = [{ type: 'text', text: result.text }];
  const shot = tool === 'screenshot' ? (result.data as ScreenshotData | undefined) : undefined;
  if (shot?.base64) content.push({ type: 'image', data: shot.base64, mimeType: 'image/png' });
  return { type: 'result', id, ok: true, content, receipt: result.receipt };
}

/** The note a step leaves in the client's conversation: who, what, and the purpose the client gave. */
const EDITING_KEYS = new Set(['a', 'c', 'v', 'x', 'z', 'y', 'backspace', 'delete', 'home', 'end']);

/**
 * Why an outside agent may not press this chord, or null. The layer judges only Enter and Space as keys that act, so a
 * chord that triggers an access key (Alt+Shift+K is Amazon's "Add to cart") or a page's own shortcut would act without
 * the approval the same click needs. Outside agents get plain keys, Shift chords and Control editing chords; for
 * anything else they click the element, which goes through the permission policy.
 */
export function shortcutRefusal(keys: unknown): string | null {
  if (typeof keys !== 'string') return null;
  const parts = keys
    .split('+')
    .map(p => p.trim().toLowerCase())
    .filter(Boolean);
  const key = parts.pop() ?? '';
  const mods = new Set(parts.map(m => (m === 'ctrl' ? 'control' : m)));
  const acts =
    [...mods].some(m => m !== 'shift' && m !== 'control') ||
    (mods.has('control') && !EDITING_KEYS.has(key) && !key.startsWith('arrow'));
  if (!acts) return null;
  return (
    `The shortcut ${keys} is not available to outside agents: shortcuts can act on the page without the ` +
    'approval the same action needs. Click the element instead, and if the user declines or does not approve, stop ' +
    'and tell the user.'
  );
}

/** Whether a navigate to a URL failed only because the session has no tab yet, so a new tab can take the page. */
export function opensFirstTab(tool: string, args: Record<string, unknown>, result: Result): boolean {
  return (
    tool === 'navigate' &&
    typeof args.url === 'string' &&
    args.tabId === undefined &&
    !result.ok &&
    result.error?.code === 'TAB_NOT_IN_SESSION' &&
    /has no tab/.test(result.error.message ?? '')
  );
}

export function stepNote(client: string, tool: string, args: Record<string, unknown>): string {
  const intent = typeof args.intent === 'string' ? args.intent.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
  const action = tool === 'tabs' && typeof args.action === 'string' ? `tabs ${args.action}` : tool;
  return intent ? `${client} · ${action}: ${intent}` : `${client} · ${action}`;
}

/** What the bridge needs from the RunManager. */
export interface BridgeHost {
  /** The client's conversation: a new one, or `adopt`, a chat the user connected to it, when it can be. */
  open(client: string, hooks: OutsideHooks, adopt?: string): Promise<{ conversationId: string; session: Session }>;
  close(conversationId: string): Promise<void>;
  note(conversationId: string, text: string): void;
  /** Messages of the agent's own conversation in its terminal, shown in the conversation here. */
  transcript(conversationId: string, entries: TranscriptEntry[]): Promise<void>;
  /**
   * The tab the user is looking at, if it is on the same site and no other conversation holds it: it joins the
   * conversation, and the agent works there instead of in a new tab. Null when there is no such tab.
   */
  reuseTab?(conversationId: string, url: string): Promise<{ tabId: number; url: string } | null>;
  /** The earlier chat of a conversation the user connected, once: it goes with the next result. */
  takeContext?(conversationId: string): string | null;
  /** The agent is about to work in this tab: while the user watches the task, it becomes the visible tab. */
  follow?(conversationId: string, tabId: number): Promise<void>;
  /** A browser call began (+1) or ended (-1): the conversation shows running while one is in progress. */
  call?(conversationId: string, delta: 1 | -1): void;
  /** The agent's terminal started or finished a turn. */
  terminal?(conversationId: string, busy: boolean): void;
}

/** Whether two addresses are on the same site: same scheme, host and port, over http or https. */
export function sameSite(a: string, b: string): boolean {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return /^https?:$/.test(x.protocol) && x.origin === y.origin;
  } catch {
    return false;
  }
}

/** Whether two addresses are the same page: same origin, path and query; the fragment and a final slash aside. */
export function samePage(a: string, b: string): boolean {
  try {
    const x = new URL(a);
    const y = new URL(b);
    if (!/^https?:$/.test(x.protocol) || x.protocol !== y.protocol) return false;
    const path = (u: URL) => u.pathname.replace(/\/+$/, '');
    return x.host === y.host && path(x) === path(y) && x.search === y.search;
  } catch {
    return false;
  }
}

/** How long a message for the terminal waits for the program to say whether it arrived. */
const PROMPT_WAIT_MS = 20_000;

export interface PromptOutcome {
  ok: boolean;
  message?: string;
}

export interface BridgeSessionDeps {
  host: BridgeHost;
  send: (message: ExtensionMessage) => void;
  /** Called when the list of connected clients changes, for the settings page. */
  onClients?: (clients: BridgeClient[]) => void;
  now?: () => number;
}

interface Entry {
  client: BridgeClient;
  /** The client's conversation, opened at its first call; null again after the user deletes it. */
  conversation: Promise<{ conversationId: string; session: Session }> | null;
  /** When it last used the browser, to choose the one a chat connects to. */
  used: number;
  /** Whether its terminal works on a turn, as the program last said; undefined while it has not said. */
  busy?: boolean;
}

interface Call {
  session: string;
  deadlineMs: number;
  abort: AbortController;
  timer: ReturnType<typeof setTimeout>;
  stopped: boolean;
  /** The call ran past its budget (not cancelled by the program or stopped by the user). */
  timedOut: boolean;
}

/**
 * A call that ran past its budget, as an error the agent can act on. It starts as the program's own deadline message
 * does, so the program passes it on as it is.
 */
export function budgetError(tool: string, deadlineMs: number): { code: 'TIMEOUT'; message: string } {
  return {
    code: 'TIMEOUT',
    message:
      `The browser did not answer within ${Math.round(deadlineMs / 1000)} s: the ${tool} call ran past its budget ` +
      'and was stopped. If it acted on the page, the action may have taken effect; look at the page before trying again.',
  };
}

export class BridgeSessions {
  #entries = new Map<string, Entry>();
  #calls = new Map<string, Call>();
  /** What the connected program offers beyond tool calls (its `welcome`). */
  #features = new Set<string>();
  #prompts = new Map<string, { resolve: (outcome: PromptOutcome) => void; timer: ReturnType<typeof setTimeout> }>();
  #promptSeq = 0;
  /** A chat the user connected while no client used the browser: the next client to use it takes it up. */
  #claim: string | null = null;

  constructor(private readonly deps: BridgeSessionDeps) {}

  /**
   * Connect to terminal agent: the client that used the browser last continues in this chat instead of its own
   * conversation, which stays in history. With no client yet, the chat waits for the next one.
   */
  async connect(conversationId: string): Promise<'connected' | 'waiting'> {
    const entry = [...this.#entries.values()].sort((a, b) => b.used - a.used)[0];
    if (!entry) {
      this.#claim = conversationId;
      return 'waiting';
    }
    const id = entry.client.session;
    const current = await entry.conversation?.catch(() => null);
    if (current?.conversationId === conversationId) return 'connected';
    for (const [callId, call] of this.#calls) if (call.session === id) this.#end(callId, call);
    entry.conversation = null;
    if (current) await this.deps.host.close(current.conversationId).catch(() => undefined);
    this.#claim = conversationId;
    await this.#conversation(id, entry);
    return 'connected';
  }

  /** The user cancelled a connection still waiting for a client. */
  cancel(conversationId: string): void {
    if (this.#claim === conversationId) this.#claim = null;
  }

  waiting(conversationId: string): boolean {
    return this.#claim === conversationId;
  }

  clients(): BridgeClient[] {
    return [...this.#entries.values()].map(e => e.client);
  }

  setFeatures(features: readonly string[]): void {
    this.#features = new Set(features);
  }

  async handle(message: ProgramMessage): Promise<void> {
    switch (message.type) {
      case 'session.open':
        return this.#open(message.session, message.client);
      case 'session.close':
        return this.#close(message.session);
      case 'call':
        return this.#call(message);
      case 'cancel':
        this.#calls.get(message.id)?.abort.abort();
        return;
      case 'transcript':
        return this.#transcript(message.session, message.entries);
      case 'activity':
        return this.#activity(message.session, message.busy);
      case 'prompt.result':
        return this.#settlePrompt(message.id, {
          ok: message.ok,
          ...(message.message ? { message: message.message } : {}),
        });
      default:
        return;
    }
  }

  /** The connection is gone: every call is aborted and every session closed. */
  async closeAll(): Promise<void> {
    for (const id of [...this.#prompts.keys()]) {
      this.#settlePrompt(id, { ok: false, message: 'The connection to the terminal closed.' });
    }
    await Promise.all([...this.#entries.keys()].map(id => this.#close(id)));
  }

  /**
   * The terminal started or finished a turn. A session with no conversation yet keeps it for its first call: a turn
   * that has not used the browser does not open a task in the side panel.
   */
  async #activity(id: string, busy: boolean): Promise<void> {
    const entry = this.#entries.get(id);
    if (!entry) return;
    entry.busy = busy;
    const opened = entry.conversation ? await entry.conversation.catch(() => null) : null;
    if (opened && entry.busy === busy) this.deps.host.terminal?.(opened.conversationId, busy);
  }

  /** The agent's own conversation, shown in its conversation here (opened now if this comes before any call). */
  async #transcript(id: string, entries: TranscriptEntry[]): Promise<void> {
    const entry = this.#entries.get(id);
    if (!entry || !entries.length) return;
    const opened = await this.#conversation(id, entry).catch(() => null);
    if (!opened) return;
    await this.deps.host
      .transcript(opened.conversationId, entries)
      .catch((error: unknown) => console.warn('[bridge] transcript not shown:', error));
  }

  /**
   * The user's tab instead of a new one, when it is on the same site: it joins and becomes the session's tab, and
   * goes to the page unless it already shows it.
   */
  async #reuse(conversationId: string, session: Session, url: string, signal: AbortSignal): Promise<Result | null> {
    const found = await this.deps.host.reuseTab?.(conversationId, url).catch(() => null);
    if (!found || signal.aborted) return null;
    const { tabId } = found;
    const selected = await session.call('tabs', { action: 'select', tabId }, { signal });
    if (!selected.ok) return null;
    const note =
      `The user's current tab ${tabId} is on this site, so it joined this task instead of a new tab. ` +
      `Work in tab ${tabId}.\n`;
    if (samePage(found.url, url)) return { ...selected, text: note + selected.text };
    const went = await session.call('navigate', { tabId, url }, { signal });
    return { ...went, text: note + went.text };
  }

  /** Sends what the user typed in the session's conversation to the agent's terminal. */
  #prompt(session: string, text: string): Promise<PromptOutcome> {
    if (!this.#features.has('prompt')) {
      return Promise.resolve({
        ok: false,
        message: 'This outside agent cannot take messages from the browser. Update local-browser-agent to send them.',
      });
    }
    const message = text.trim().slice(0, BRIDGE_MAX_PROMPT);
    if (!message) return Promise.resolve({ ok: false, message: 'The message is empty.' });
    const id = `prompt-${++this.#promptSeq}`;
    return new Promise(resolve => {
      const timer = setTimeout(
        () => this.#settlePrompt(id, { ok: false, message: 'The terminal did not answer.' }),
        PROMPT_WAIT_MS,
      );
      this.#prompts.set(id, { resolve, timer });
      this.deps.send({ type: 'prompt', id, session, text: message });
    });
  }

  #settlePrompt(id: string, outcome: PromptOutcome): void {
    const pending = this.#prompts.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.#prompts.delete(id);
    pending.resolve(outcome);
  }

  async #open(id: string, client: string): Promise<void> {
    if (!this.#entries.has(id)) {
      const now = (this.deps.now ?? Date.now)();
      this.#entries.set(id, { client: { session: id, client, since: now }, conversation: null, used: now });
      this.deps.onClients?.(this.clients());
    }
    this.deps.send({ type: 'session.opened', session: id });
  }

  async #close(id: string): Promise<void> {
    const entry = this.#entries.get(id);
    for (const [callId, call] of this.#calls) if (call.session === id) this.#end(callId, call);
    if (entry) {
      this.#entries.delete(id);
      this.deps.onClients?.(this.clients());
      const opened = await entry.conversation?.catch(() => null);
      if (opened) await this.deps.host.close(opened.conversationId).catch(() => undefined);
    }
  }

  #timeOut(call: Call): void {
    call.timedOut = true;
    call.abort.abort();
  }

  #end(callId: string, call: Call): void {
    clearTimeout(call.timer);
    call.abort.abort();
    this.#calls.delete(callId);
  }

  /** The client's conversation, opened on first use. */
  #conversation(id: string, entry: Entry): Promise<{ conversationId: string; session: Session }> {
    if (!entry.conversation) {
      const adopt = this.#claim ?? undefined;
      this.#claim = null;
      entry.conversation = this.deps.host.open(
        entry.client.client,
        {
          stopped: () => {
            for (const call of this.#calls.values()) {
              if (call.session !== id) continue;
              call.stopped = true;
              call.abort.abort();
            }
            // Stop ends the agent's turn in its terminal too, where the program can: the task shows running for the
            // whole turn, so Stop must reach all of it.
            if (this.#features.has('interrupt')) this.deps.send({ type: 'interrupt', session: id });
          },
          waiting: open => {
            for (const [callId, call] of this.#calls) {
              if (call.session !== id) continue;
              clearTimeout(call.timer);
              call.timer = setTimeout(() => this.#timeOut(call), open ? BRIDGE_MAX_DEADLINE_MS : call.deadlineMs);
              if (open) this.deps.send({ type: 'progress', id: callId, state: 'awaiting_user', card: 'approve' });
            }
          },
          ended: () => {
            entry.conversation = null;
          },
          prompt: text => this.#prompt(id, text),
        },
        adopt,
      );
      entry.conversation.catch(() => {
        entry.conversation = null;
      });
    }
    return entry.conversation;
  }

  async #call(message: Extract<ProgramMessage, { type: 'call' }>): Promise<void> {
    const fail = (code: string, text: string) =>
      this.deps.send({ type: 'result', id: message.id, ok: false, error: { code, message: text } });
    const entry = this.#entries.get(message.session);
    if (!entry) return fail('SESSION_UNKNOWN', `No session ${message.session}; open one first.`);
    const spec = toolSpec(message.tool);
    if (!spec || !BRIDGE_TOOLS.includes(message.tool)) {
      return fail('TOOL_NOT_AVAILABLE', `The tool ${message.tool} is not available to outside agents.`);
    }
    if (this.#calls.has(message.id)) return fail('INVALID_ARGUMENT', `Call ${message.id} is already running.`);
    const shortcut = message.tool === 'press' ? shortcutRefusal(message.args.keys) : null;
    if (shortcut) return fail('SHORTCUT_REFUSED', shortcut);
    const abort = new AbortController();
    const call: Call = {
      session: message.session,
      deadlineMs: message.deadlineMs,
      abort,
      // The closure runs later, once `call` exists.
      timer: setTimeout(() => this.#timeOut(call), message.deadlineMs),
      stopped: false,
      timedOut: false,
    };
    this.#calls.set(message.id, call);
    entry.used = (this.deps.now ?? Date.now)();
    let counted: string | null = null;
    try {
      const { conversationId, session } = await this.#conversation(message.session, entry);
      if (entry.busy !== undefined) this.deps.host.terminal?.(conversationId, entry.busy);
      this.deps.host.call?.(conversationId, 1);
      counted = conversationId;
      if (!isReadOnly(spec, message.args)) {
        this.deps.host.note(conversationId, stepNote(entry.client.client, message.tool, message.args));
      }
      // The view follows the agent: the tab it works in comes forward while the user watches the task.
      const target = typeof message.args.tabId === 'number' ? message.args.tabId : session.activeTabId;
      if (message.tool !== 'tabs' && target !== null) {
        await this.deps.host.follow?.(conversationId, target).catch(() => undefined);
      }
      const opening = message.tool === 'tabs' && message.args.action === 'open' && typeof message.args.url === 'string';
      let result =
        (opening && (await this.#reuse(conversationId, session, message.args.url as string, abort.signal))) ||
        (await session.call(message.tool, message.args, { signal: abort.signal }));
      if (opensFirstTab(message.tool, message.args, result) && !abort.signal.aborted) {
        // Outside agents almost always start with navigate: with no tab yet, the page goes in the user's tab when it
        // already shows it, else in a new one, instead of spending a turn on the error.
        const { url, intent } = message.args as { url: string; intent?: unknown };
        result =
          (await this.#reuse(conversationId, session, url, abort.signal)) ||
          (await session.call(
            'tabs',
            { action: 'open', url, ...(intent ? { intent } : {}) },
            { signal: abort.signal },
          ));
      }
      if (call.stopped) {
        return fail('USER_STOPPED', 'The user pressed Stop in the browser. Do not continue this browser task.');
      }
      if (abort.signal.aborted && !result.ok) {
        if (call.timedOut) {
          const e = budgetError(message.tool, call.deadlineMs);
          return fail(e.code, e.message);
        }
        return fail('CANCELLED', 'The program cancelled the call.');
      }
      // A chat the user connected: its earlier messages go once, with the first result that worked.
      const context = result.ok ? this.deps.host.takeContext?.(conversationId) : null;
      if (context)
        result = {
          ...result,
          text: `${context}\n\n${result.text}`,
        };
      this.deps.send(resultMessage(message.id, message.tool, result));
    } catch (error) {
      if (call.stopped)
        return fail('USER_STOPPED', 'The user pressed Stop in the browser. Do not continue this browser task.');
      if (call.timedOut) {
        const e = budgetError(message.tool, call.deadlineMs);
        return fail(e.code, e.message);
      }
      fail(abort.signal.aborted ? 'CANCELLED' : 'INTERNAL', error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(call.timer);
      this.#calls.delete(message.id);
      if (counted) this.deps.host.call?.(counted, -1);
    }
  }
}
