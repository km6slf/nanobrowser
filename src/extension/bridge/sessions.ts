// The MCP bridge's sessions: each outside client the bridge program connects gets its own layer session, made like an
// agent session (the hand-over policy, the defused page-content boundary, the blocked sites), with no `human` or
// `files` capability and its own tab scope. It starts with no tabs: the client opens one with `tabs`.
// Phase 1 of nanobrowser#381 serves read-only tools and moving between pages; a write the gate classifies is
// declined, because outside clients get approval cards only once the side panel shows them (phase 2).
import { argsJsonSchema, TOOL_SPECS } from '@src/browser-control';
import type { Controller, Result, ScreenshotData, Session, UserPrompt } from '@src/browser-control';
import { createAgentSession } from '../agent-session';
import type { BridgeTool, ExtensionMessage, ProgramMessage, ResultContent } from './protocol';
import type { BridgeClient } from '@src/store/bridge';

/** The tools outside clients may call: reading, and moving between pages and tabs, which never ask. */
export const BRIDGE_TOOLS: readonly string[] = ['tabs', 'navigate', 'snapshot', 'find', 'read', 'screenshot', 'wait'];

/** The tool list sent to the bridge program, from the layer's own catalogue. */
export function bridgeTools(): BridgeTool[] {
  return TOOL_SPECS.filter(spec => spec.available && BRIDGE_TOOLS.includes(spec.name)).map(spec => ({
    name: spec.name,
    description: spec.description,
    inputSchema: argsJsonSchema(spec),
    readOnly: spec.readOnly === true,
  }));
}

/** Prompts for tabs a bridge session holds: until the side panel shows them (phase 2), every write is declined. */
export const BRIDGE_PROMPT: UserPrompt = {
  confirm: async () => 'decline',
  ask: async () => ({ outcome: 'cancel' }),
};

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

export interface BridgeSessionDeps {
  controller: () => Promise<Controller>;
  blockedSites: () => string[];
  send: (message: ExtensionMessage) => void;
  /** Called when the list of connected clients changes, for the settings page. */
  onClients?: (clients: BridgeClient[]) => void;
  now?: () => number;
}

interface Entry {
  session: Session;
  client: BridgeClient;
}

export class BridgeSessions {
  #entries = new Map<string, Entry>();
  #calls = new Map<string, { abort: AbortController; session: string }>();

  constructor(private readonly deps: BridgeSessionDeps) {}

  /** Whether a bridge session holds the tab, so its prompts come to the bridge. */
  owns(tabId: number): boolean {
    for (const entry of this.#entries.values()) if (entry.session.hasTab(tabId)) return true;
    return false;
  }

  clients(): BridgeClient[] {
    return [...this.#entries.values()].map(e => e.client);
  }

  async handle(message: ProgramMessage): Promise<void> {
    switch (message.type) {
      case 'session.open':
        return this.#open(message.session, message.client);
      case 'session.close':
        return this.#close(message.session, true);
      case 'call':
        return this.#call(message);
      case 'cancel':
        this.#calls.get(message.id)?.abort.abort();
        return;
      default:
        return;
    }
  }

  /** The blocked-site list changed: every open session gets it at once. */
  async refreshPolicies(): Promise<void> {
    const blocked = this.deps.blockedSites();
    await Promise.all(
      [...this.#entries.values()].map(e => e.session.setUrlPolicy({ allow: [], deny: [], blocked }).catch(() => {})),
    );
  }

  /** The connection is gone: every call is aborted and every session closed. */
  async closeAll(): Promise<void> {
    for (const call of this.#calls.values()) call.abort.abort();
    await Promise.all([...this.#entries.keys()].map(id => this.#close(id, false)));
  }

  async #open(id: string, client: string): Promise<void> {
    if (!this.#entries.has(id)) {
      const controller = await this.deps.controller();
      const session = createAgentSession(controller, {
        capabilities: [],
        urlPolicy: { allow: [], deny: [], blocked: this.deps.blockedSites() },
        decideWrite: () => ({ decision: 'ask', canRemember: false }),
      });
      this.#entries.set(id, { session, client: { session: id, client, since: (this.deps.now ?? Date.now)() } });
      this.deps.onClients?.(this.clients());
    }
    this.deps.send({ type: 'session.opened', session: id });
  }

  async #close(id: string, reply: boolean): Promise<void> {
    const entry = this.#entries.get(id);
    for (const [callId, call] of this.#calls) {
      if (call.session === id) {
        call.abort.abort();
        this.#calls.delete(callId);
      }
    }
    if (entry) {
      this.#entries.delete(id);
      this.deps.onClients?.(this.clients());
      await entry.session.controller.closeSession(entry.session).catch(() => {});
    }
    if (reply) this.deps.send({ type: 'session.closed', session: id });
  }

  async #call(message: Extract<ProgramMessage, { type: 'call' }>): Promise<void> {
    const fail = (code: string, text: string) =>
      this.deps.send({ type: 'result', id: message.id, ok: false, error: { code, message: text } });
    const entry = this.#entries.get(message.session);
    if (!entry) return fail('SESSION_UNKNOWN', `No session ${message.session}; open one first.`);
    if (!BRIDGE_TOOLS.includes(message.tool)) {
      return fail('TOOL_NOT_AVAILABLE', `The tool ${message.tool} is not available to outside agents.`);
    }
    if (this.#calls.has(message.id)) return fail('INVALID_ARGUMENT', `Call ${message.id} is already running.`);
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), message.deadlineMs);
    this.#calls.set(message.id, { abort, session: message.session });
    try {
      const result = await entry.session.call(message.tool, message.args, { signal: abort.signal });
      if (abort.signal.aborted && !result.ok) {
        return fail('CANCELLED', 'The call was cancelled or ran past its deadline.');
      }
      this.deps.send(resultMessage(message.id, message.tool, result));
    } catch (error) {
      fail(abort.signal.aborted ? 'CANCELLED' : 'INTERNAL', error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timer);
      this.#calls.delete(message.id);
    }
  }
}
