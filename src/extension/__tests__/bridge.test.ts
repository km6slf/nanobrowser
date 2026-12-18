import { describe, expect, it, vi } from 'vitest';
import { BridgeConnection, PING_MS, type BridgeSocket } from '../bridge/connection';
import { parseProgramMessage, type ExtensionMessage } from '../bridge/protocol';
import {
  BRIDGE_TOOLS,
  BridgeSessions,
  samePage,
  sameSite,
  bridgeTools,
  resultMessage,
  stepNote,
  shortcutRefusal,
  type BridgeHost,
} from '../bridge/sessions';
import type { OutsideHooks } from '../run-manager';
import { bridgeSettingsFrom, newBridgeToken, type BridgeSettings } from '@src/store/bridge';
import type { Result, Session } from '@src/browser-control';

describe('bridge protocol', () => {
  it('accepts the program’s messages and fills defaults', () => {
    expect(parseProgramMessage('{"type":"call","id":"1","session":"s","tool":"read"}')).toEqual({
      type: 'call',
      id: '1',
      session: 's',
      tool: 'read',
      args: {},
      deadlineMs: 30_000,
    });
    expect(parseProgramMessage('{"type":"session.open","session":"s"}')).toMatchObject({ client: 'client' });
    expect(parseProgramMessage('{"type":"welcome","protocol":1}')).toEqual({
      type: 'welcome',
      protocol: 1,
      features: [],
    });
    expect(parseProgramMessage('{"type":"activity","session":"s","busy":true}')).toEqual({
      type: 'activity',
      session: 's',
      busy: true,
    });
    expect(parseProgramMessage('{"type":"activity","session":"s","busy":"yes"}')).toBeNull();
  });

  it('takes a transcript of user and assistant texts only, and bounded', () => {
    const entry = { id: 'm', role: 'assistant', text: 'hi' };
    expect(parseProgramMessage(JSON.stringify({ type: 'transcript', session: 's', entries: [entry] }))).toEqual({
      type: 'transcript',
      session: 's',
      entries: [entry],
    });
    const system = { ...entry, role: 'system' };
    expect(parseProgramMessage(JSON.stringify({ type: 'transcript', session: 's', entries: [system] }))).toBeNull();
    const long = { ...entry, text: 'x'.repeat(64_001) };
    expect(parseProgramMessage(JSON.stringify({ type: 'transcript', session: 's', entries: [long] }))).toBeNull();
  });

  it('drops anything malformed or unknown', () => {
    for (const frame of ['', 'not json', '[]', '{"type":"eval","code":"x"}', '{"type":"call","id":"1"}', 42]) {
      expect(parseProgramMessage(frame)).toBeNull();
    }
    expect(parseProgramMessage('{"type":"call","id":"1","session":"s","tool":"read","deadlineMs":3600000}')).toBeNull();
  });
});

describe('bridge settings', () => {
  it('makes 43-character base64url tokens and keeps only valid stored values', () => {
    const token = newBridgeToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newBridgeToken()).not.toBe(token);
    expect(bridgeSettingsFrom({ enabled: true, token, port: 50000 })).toEqual({ enabled: true, token, port: 50000 });
    expect(bridgeSettingsFrom({ enabled: 'yes', token: 'short', port: 80 })).toEqual({
      enabled: false,
      token: '',
      port: 47811,
    });
  });
});

describe('bridge tools', () => {
  it('offers the catalogue without ask_user and upload, with JSON schemas from the layer’s catalogue', () => {
    const tools = bridgeTools();
    expect(tools.map(t => t.name).sort()).toEqual([...BRIDGE_TOOLS].sort());
    for (const tool of tools) expect(tool.inputSchema).toMatchObject({ type: 'object' });
    expect(tools.map(t => t.name)).toContain('click');
    expect(tools.map(t => t.name)).not.toContain('ask_user');
    expect(tools.map(t => t.name)).not.toContain('upload');
  });

  it('sends the layer’s rendered text, a screenshot’s image, and errors with their code', () => {
    const ok = { ok: true, text: '<page-content>hi</page-content>', data: { base64: 'AAA' } } as unknown as Result;
    expect(resultMessage('1', 'screenshot', ok)).toEqual({
      type: 'result',
      id: '1',
      ok: true,
      content: [
        { type: 'text', text: '<page-content>hi</page-content>' },
        { type: 'image', data: 'AAA', mimeType: 'image/png' },
      ],
      receipt: undefined,
    });
    const bad = {
      ok: false,
      text: 'Ref e9 is stale',
      error: { code: 'STALE_REF', message: 'stale' },
    } as unknown as Result;
    expect(resultMessage('2', 'read', bad)).toEqual({
      type: 'result',
      id: '2',
      ok: false,
      error: { code: 'STALE_REF', message: 'Ref e9 is stale' },
    });
  });
});

function fakeHost() {
  const calls: Array<{ tool: string; args: unknown; signal?: AbortSignal }> = [];
  const opened: Array<{ client: string; hooks: OutsideHooks; adopt?: string }> = [];
  const closed: string[] = [];
  const notes: string[] = [];
  const transcripts: Array<{ conversationId: string; entries: unknown[] }> = [];
  const session = {
    async call(tool: string, args: unknown, options: { signal?: AbortSignal } = {}) {
      calls.push({ tool, args, signal: options.signal });
      if (tool === 'navigate' && !(args as { tabId?: number }).tabId) {
        const message = 'The session has no tab. Share or open a tab first.';
        return { ok: false, text: message, error: { code: 'TAB_NOT_IN_SESSION', message } };
      }
      if (tool === 'wait' || tool === 'click') {
        await new Promise<void>(resolve => options.signal?.addEventListener('abort', () => resolve()));
        return { ok: false, text: 'aborted', error: { code: 'CANCELLED', message: 'aborted' } };
      }
      return { ok: true, text: `«${tool}»` };
    },
  } as unknown as Session;
  const host: BridgeHost = {
    open: async (client, hooks, adopt) => {
      opened.push({ client, hooks, ...(adopt ? { adopt } : {}) });
      return { conversationId: adopt ?? `c${opened.length}`, session };
    },
    close: async id => void closed.push(id),
    note: (_id, text) => void notes.push(text),
    transcript: async (conversationId, entries) => void transcripts.push({ conversationId, entries }),
  };
  return { host, calls, opened, closed, notes, transcripts };
}

function sessions() {
  const fake = fakeHost();
  const sent: ExtensionMessage[] = [];
  const clientLists: unknown[] = [];
  const s = new BridgeSessions({
    host: fake.host,
    send: m => sent.push(m),
    onClients: list => clientLists.push(list),
    now: () => 1,
  });
  return { s, sent, fake, clientLists };
}

const tick = () => new Promise(r => setTimeout(r, 0));

describe('BridgeSessions', () => {
  it('opens the client’s conversation at its first call, not when the client connects', async () => {
    const { s, sent, fake, clientLists } = sessions();
    await s.handle({ type: 'session.open', session: 'a', client: 'opencode' });
    expect(sent).toEqual([{ type: 'session.opened', session: 'a' }]);
    expect(clientLists.at(-1)).toEqual([{ session: 'a', client: 'opencode', since: 1 }]);
    expect(fake.opened).toHaveLength(0);
    await s.handle({ type: 'call', id: '1', session: 'a', tool: 'read', args: {}, deadlineMs: 1000 });
    await s.handle({ type: 'call', id: '2', session: 'a', tool: 'snapshot', args: {}, deadlineMs: 1000 });
    expect(fake.opened.map(o => o.client)).toEqual(['opencode']);
  });

  it('serves the catalogue but ask_user and upload, and refuses unknown sessions', async () => {
    const { s, sent, fake } = sessions();
    await s.handle({ type: 'session.open', session: 'a', client: 'c' });
    await s.handle({ type: 'call', id: '1', session: 'a', tool: 'read', args: { x: 1 }, deadlineMs: 1000 });
    await s.handle({ type: 'call', id: '2', session: 'a', tool: 'ask_user', args: {}, deadlineMs: 1000 });
    await s.handle({ type: 'call', id: '3', session: 'a', tool: 'upload', args: {}, deadlineMs: 1000 });
    await s.handle({ type: 'call', id: '4', session: 'b', tool: 'read', args: {}, deadlineMs: 1000 });
    expect(fake.calls.map(c => c.tool)).toEqual(['read']);
    expect(sent.slice(1)).toEqual([
      { type: 'result', id: '1', ok: true, content: [{ type: 'text', text: '«read»' }], receipt: undefined },
      expect.objectContaining({ id: '2', ok: false, error: expect.objectContaining({ code: 'TOOL_NOT_AVAILABLE' }) }),
      expect.objectContaining({ id: '3', ok: false, error: expect.objectContaining({ code: 'TOOL_NOT_AVAILABLE' }) }),
      expect.objectContaining({ id: '4', ok: false, error: expect.objectContaining({ code: 'SESSION_UNKNOWN' }) }),
    ]);
  });

  it('notes actions in the conversation with their purpose, and not reads', async () => {
    const { s, fake } = sessions();
    await s.handle({ type: 'session.open', session: 'a', client: 'OpenCode' });
    await s.handle({ type: 'call', id: '1', session: 'a', tool: 'read', args: {}, deadlineMs: 1000 });
    await s.handle({
      type: 'call',
      id: '2',
      session: 'a',
      tool: 'scroll',
      args: { intent: 'See more' },
      deadlineMs: 1000,
    });
    await s.handle({ type: 'call', id: '3', session: 'a', tool: 'tabs', args: { action: 'list' }, deadlineMs: 1000 });
    expect(fake.notes).toEqual(['OpenCode · scroll: See more']);
  });

  it('extends the deadline while a card waits and tells the program', async () => {
    vi.useFakeTimers();
    try {
      const { s, sent, fake } = sessions();
      await s.handle({ type: 'session.open', session: 'a', client: 'c' });
      const running = s.handle({ type: 'call', id: '1', session: 'a', tool: 'click', args: {}, deadlineMs: 500 });
      await vi.advanceTimersByTimeAsync(0);
      fake.opened[0].hooks.waiting(true);
      expect(sent.at(-1)).toEqual({ type: 'progress', id: '1', state: 'awaiting_user', card: 'approve' });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(fake.calls[0].signal?.aborted).toBe(false);
      fake.opened[0].hooks.waiting(false);
      await vi.advanceTimersByTimeAsync(600);
      await running;
      // Past its budget once the card closed: an error that says so, not a cancellation.
      expect(sent.at(-1)).toMatchObject({ id: '1', ok: false, error: { code: 'TIMEOUT' } });
      expect((sent.at(-1) as { error: { message: string } }).error.message).toMatch(
        /^The browser did not answer within 1 s: the click call ran past its budget/,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('ends pending calls on Stop with a message the agent cannot mistake', async () => {
    const { s, sent, fake } = sessions();
    await s.handle({ type: 'session.open', session: 'a', client: 'c' });
    const running = s.handle({ type: 'call', id: '1', session: 'a', tool: 'click', args: {}, deadlineMs: 60_000 });
    await tick();
    fake.opened[0].hooks.stopped();
    await running;
    expect(sent.at(-1)).toMatchObject({ id: '1', ok: false, error: { code: 'USER_STOPPED' } });
  });

  it('aborts on cancel; closes the conversation’s session when the client leaves', async () => {
    const { s, sent, fake } = sessions();
    await s.handle({ type: 'session.open', session: 'a', client: 'c' });
    const running = s.handle({ type: 'call', id: '1', session: 'a', tool: 'wait', args: {}, deadlineMs: 60_000 });
    await tick();
    await s.handle({ type: 'cancel', id: '1' });
    await running;
    expect(fake.calls[0].signal?.aborted).toBe(true);
    expect(sent.at(-1)).toMatchObject({ id: '1', ok: false, error: { code: 'CANCELLED' } });
    await s.handle({ type: 'session.close', session: 'a' });
    expect(fake.closed).toEqual(['c1']);
  });

  it('opens a new conversation after the user deleted the old one', async () => {
    const { s, fake } = sessions();
    await s.handle({ type: 'session.open', session: 'a', client: 'c' });
    await s.handle({ type: 'call', id: '1', session: 'a', tool: 'read', args: {}, deadlineMs: 1000 });
    fake.opened[0].hooks.ended();
    await s.handle({ type: 'call', id: '2', session: 'a', tool: 'read', args: {}, deadlineMs: 1000 });
    expect(fake.opened).toHaveLength(2);
  });

  it('opens a first tab when navigate finds none, and leaves other navigates alone', async () => {
    const { s, sent, fake } = sessions();
    await s.handle({ type: 'session.open', session: 'a', client: 'c' });
    await s.handle({
      type: 'call',
      id: '1',
      session: 'a',
      tool: 'navigate',
      args: { url: 'https://x.test/', intent: 'Go' },
      deadlineMs: 1000,
    });
    expect(fake.calls.map(c => [c.tool, c.args])).toEqual([
      ['navigate', { url: 'https://x.test/', intent: 'Go' }],
      ['tabs', { action: 'open', url: 'https://x.test/', intent: 'Go' }],
    ]);
    expect(sent.at(-1)).toMatchObject({ type: 'result', id: '1', ok: true });
    await s.handle({
      type: 'call',
      id: '2',
      session: 'a',
      tool: 'navigate',
      args: { action: 'back' },
      deadlineMs: 1000,
    });
    expect(fake.calls).toHaveLength(3);
    expect(sent.at(-1)).toMatchObject({ type: 'result', id: '2', ok: false });
  });

  it('refuses shortcut chords that could act without approval', async () => {
    for (const keys of ['Shift+Alt+K', 'Alt+K', 'Meta+Enter', 'Control+S', 'ctrl+Enter', 'Control+Shift+P']) {
      expect(shortcutRefusal(keys), keys).toMatch(/not available to outside agents/);
    }
    for (const keys of ['Enter', 'Escape', 'Tab', 'Shift+Tab', 'Control+A', 'Control+Z', 'ctrl+ArrowLeft', 'k']) {
      expect(shortcutRefusal(keys), keys).toBeNull();
    }
    const { s, sent, fake } = sessions();
    await s.handle({ type: 'session.open', session: 'a', client: 'c' });
    await s.handle({
      type: 'call',
      id: '1',
      session: 'a',
      tool: 'press',
      args: { keys: 'Shift+Alt+K' },
      deadlineMs: 1000,
    });
    expect(fake.calls).toHaveLength(0);
    expect(sent.at(-1)).toMatchObject({ type: 'result', id: '1', ok: false, error: { code: 'SHORTCUT_REFUSED' } });
  });

  it('shows the terminal’s messages in the session’s conversation, opening it if needed', async () => {
    const { s, fake } = sessions();
    await s.handle({ type: 'session.open', session: 'a', client: 'opencode' });
    const entries = [{ id: 'msg_1', role: 'user' as const, text: 'Find a mug' }];
    await s.handle({ type: 'transcript', session: 'a', entries });
    expect(fake.opened).toHaveLength(1);
    expect(fake.transcripts).toEqual([{ conversationId: 'c1', entries }]);
    await s.handle({ type: 'transcript', session: 'unknown', entries });
    expect(fake.transcripts).toHaveLength(1);
  });

  it('sends what the user types to the terminal, when the program takes messages', async () => {
    const { s, sent, fake } = sessions();
    await s.handle({ type: 'session.open', session: 'a', client: 'opencode' });
    await s.handle({ type: 'call', id: '1', session: 'a', tool: 'read', args: {}, deadlineMs: 1000 });
    const hooks = fake.opened[0]!.hooks;
    // An older program says nothing about prompts: the message is refused here, with how to fix it.
    expect(await hooks.prompt('hi')).toMatchObject({ ok: false, message: expect.stringMatching(/Update/) });
    s.setFeatures(['transcript', 'prompt']);
    const pending = hooks.prompt('  Use the blue one  ');
    const prompt = sent.find(m => m.type === 'prompt') as Extract<ExtensionMessage, { type: 'prompt' }>;
    expect(prompt).toMatchObject({ session: 'a', text: 'Use the blue one' });
    await s.handle({ type: 'prompt.result', id: prompt.id, ok: true });
    expect(await pending).toEqual({ ok: true });
    const refused = hooks.prompt('again');
    const second = sent.filter(m => m.type === 'prompt').at(-1) as Extract<ExtensionMessage, { type: 'prompt' }>;
    await s.handle({ type: 'prompt.result', id: second.id, ok: false, message: 'gone' });
    expect(await refused).toEqual({ ok: false, message: 'gone' });
    // A message waiting when the connection closes is answered as not sent.
    const cut = hooks.prompt('still there?');
    await s.closeAll();
    expect((await cut).ok).toBe(false);
  });

  it('reports each browser call’s start and end, and the terminal’s turns once the session has a conversation', async () => {
    const { s, fake } = sessions();
    const activity: string[] = [];
    fake.host.call = (id, delta) => void activity.push(`${id} call ${delta > 0 ? '+1' : '-1'}`);
    fake.host.terminal = (id, busy) => void activity.push(`${id} terminal ${busy ? 'busy' : 'idle'}`);
    await s.handle({ type: 'session.open', session: 'a', client: 'opencode' });
    // A turn that has not used the browser opens no task: it is kept for the first call.
    await s.handle({ type: 'activity', session: 'a', busy: true });
    expect(fake.opened).toHaveLength(0);
    expect(activity).toEqual([]);
    await s.handle({ type: 'call', id: '1', session: 'a', tool: 'read', args: {}, deadlineMs: 1000 });
    expect(activity).toEqual(['c1 terminal busy', 'c1 call +1', 'c1 call -1']);
    await s.handle({ type: 'activity', session: 'a', busy: false });
    await s.handle({ type: 'activity', session: 'unknown', busy: true });
    expect(activity.at(-1)).toBe('c1 terminal idle');
    expect(activity).toHaveLength(4);
  });

  it('counts a refused call’s end too, so the task does not stay running', async () => {
    const { s, fake } = sessions();
    const calls: number[] = [];
    fake.host.call = (_id, delta) => void calls.push(delta);
    await s.handle({ type: 'session.open', session: 'a', client: 'opencode' });
    fake.host.open = async () => {
      throw new Error('no conversation');
    };
    await s.handle({ type: 'call', id: '1', session: 'a', tool: 'read', args: {}, deadlineMs: 1000 });
    expect(calls).toEqual([]);
  });

  it('asks the program to end the terminal’s turn on Stop, when it can', async () => {
    const { s, sent, fake } = sessions();
    await s.handle({ type: 'session.open', session: 'a', client: 'opencode' });
    await s.handle({ type: 'call', id: '1', session: 'a', tool: 'read', args: {}, deadlineMs: 1000 });
    const hooks = fake.opened[0]!.hooks;
    hooks.stopped();
    expect(sent.some(m => m.type === 'interrupt')).toBe(false);
    s.setFeatures(['transcript', 'prompt', 'activity', 'interrupt']);
    hooks.stopped();
    expect(sent.filter(m => m.type === 'interrupt')).toEqual([{ type: 'interrupt', session: 'a' }]);
  });

  it('works in the user’s tab when it is on the same site, else opens a new one', async () => {
    const { s, sent, fake } = sessions();
    const reused: string[] = [];
    let offer: { tabId: number; url: string } | null = { tabId: 7, url: 'http://127.0.0.1:5179/shop/#top' };
    fake.host.reuseTab = async (_conversationId, url) => {
      reused.push(url);
      return offer;
    };
    await s.handle({ type: 'session.open', session: 'a', client: 'opencode' });
    const open = { action: 'open', url: 'http://127.0.0.1:5179/shop/' };
    await s.handle({ type: 'call', id: '1', session: 'a', tool: 'tabs', args: open, deadlineMs: 1000 });
    expect(fake.calls.map(c => [c.tool, c.args])).toEqual([['tabs', { action: 'select', tabId: 7 }]]);
    const first = sent.find(m => m.type === 'result') as Extract<ExtensionMessage, { type: 'result'; ok: true }>;
    expect(first.content[0]).toMatchObject({ text: expect.stringMatching(/current tab 7 is on this site/) });
    // Another page of the site: the tab joins and goes there. navigate with no tab yet goes the same way.
    const product = 'http://127.0.0.1:5179/shop/product/mug';
    await s.handle({ type: 'call', id: '2', session: 'a', tool: 'navigate', args: { url: product }, deadlineMs: 1000 });
    expect(fake.calls.slice(1).map(c => [c.tool, c.args])).toEqual([
      ['navigate', { url: product }],
      ['tabs', { action: 'select', tabId: 7 }],
      ['navigate', { tabId: 7, url: product }],
    ]);
    // No such tab: a new one opens.
    offer = null;
    await s.handle({ type: 'call', id: '3', session: 'a', tool: 'tabs', args: open, deadlineMs: 1000 });
    expect(fake.calls.at(-1)).toMatchObject({ tool: 'tabs', args: open });
    expect(reused).toEqual([open.url, product, open.url]);
  });

  it('brings the tab the agent works in forward first, but not for tabs calls', async () => {
    const { s, fake } = sessions();
    const followed: number[] = [];
    fake.host.follow = async (_conversationId, tabId) => void followed.push(tabId);
    await s.handle({ type: 'session.open', session: 'a', client: 'opencode' });
    await s.handle({ type: 'call', id: '1', session: 'a', tool: 'read', args: { tabId: 5 }, deadlineMs: 1000 });
    const list = { action: 'list', tabId: 6 };
    await s.handle({ type: 'call', id: '2', session: 'a', tool: 'tabs', args: list, deadlineMs: 1000 });
    expect(followed).toEqual([5]);
  });

  it('connects a chat to the client that used the browser last, its own conversation closing', async () => {
    const { s, sent, fake } = sessions();
    let context: string | null = null;
    fake.host.takeContext = () => {
      const taken = context;
      context = null;
      return taken;
    };
    await s.handle({ type: 'session.open', session: 'a', client: 'opencode' });
    await s.handle({ type: 'call', id: '1', session: 'a', tool: 'read', args: {}, deadlineMs: 1000 });
    context = 'EARLIER';
    expect(await s.connect('chat')).toBe('connected');
    expect(fake.closed).toEqual(['c1']);
    expect(fake.opened.map(o => o.adopt)).toEqual([undefined, 'chat']);
    // Connecting again to the same chat changes nothing.
    expect(await s.connect('chat')).toBe('connected');
    expect(fake.opened).toHaveLength(2);
    // The earlier chat goes once, with the next result.
    await s.handle({ type: 'call', id: '2', session: 'a', tool: 'read', args: {}, deadlineMs: 1000 });
    await s.handle({ type: 'call', id: '3', session: 'a', tool: 'read', args: {}, deadlineMs: 1000 });
    const texts = sent
      .filter(m => m.type === 'result')
      .map(m => (m as Extract<ExtensionMessage, { type: 'result'; ok: true }>).content[0])
      .map(c => (c as { text: string }).text);
    expect(texts).toEqual(['«read»', 'EARLIER\n\n«read»', '«read»']);
  });

  it('keeps a connected chat for the next client to use the browser when none has, until cancelled', async () => {
    const { s, fake } = sessions();
    expect(await s.connect('chat')).toBe('waiting');
    expect(s.waiting('chat')).toBe(true);
    s.cancel('chat');
    expect(s.waiting('chat')).toBe(false);
    expect(await s.connect('chat')).toBe('waiting');
    await s.handle({ type: 'session.open', session: 'a', client: 'opencode' });
    await s.handle({ type: 'call', id: '1', session: 'a', tool: 'read', args: {}, deadlineMs: 1000 });
    expect(fake.opened.map(o => o.adopt)).toEqual(['chat']);
    expect(s.waiting('chat')).toBe(false);
  });

  it('takes the same site as the same scheme, host and port', () => {
    expect(sameSite('https://shop.example/cart', 'https://shop.example/product/1?x=2')).toBe(true);
    expect(sameSite('https://shop.example/', 'http://shop.example/')).toBe(false);
    expect(sameSite('https://shop.example/', 'https://www.shop.example/')).toBe(false);
    expect(sameSite('http://127.0.0.1:5179/', 'http://127.0.0.1:8080/')).toBe(false);
    expect(sameSite('chrome://settings', 'chrome://settings')).toBe(false);
  });

  it('takes the same page as the same address without its fragment or final slash', () => {
    expect(samePage('https://shop.example/cart/?a=1#top', 'https://shop.example/cart?a=1')).toBe(true);
    expect(samePage('https://shop.example/cart', 'https://shop.example/cart?a=1')).toBe(false);
    expect(samePage('https://shop.example/cart', 'http://shop.example/cart')).toBe(false);
    expect(samePage('https://a.example/', 'https://b.example/')).toBe(false);
    expect(samePage('chrome://settings', 'chrome://settings')).toBe(false);
    expect(samePage('not a url', 'https://a.example/')).toBe(false);
  });

  it('writes a short step note', () => {
    expect(stepNote('OpenCode', 'tabs', { action: 'open', intent: '  Open\nthe shop ' })).toBe(
      'OpenCode · tabs open: Open the shop',
    );
    expect(stepNote('OpenCode', 'click', {})).toBe('OpenCode · click');
  });
});

class FakeSocket implements BridgeSocket {
  readyState = 0;
  sent: unknown[] = [];
  closedWith: number | null = null;
  onopen: BridgeSocket['onopen'] = null;
  onmessage: BridgeSocket['onmessage'] = null;
  onclose: BridgeSocket['onclose'] = null;
  onerror: BridgeSocket['onerror'] = null;
  constructor(readonly url: string) {}
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close(code = 1000) {
    this.closedWith = code;
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  receive(message: object) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  drop(code: number) {
    this.readyState = 3;
    this.onclose?.({ code, reason: '' });
  }
}

function connection(settings: BridgeSettings) {
  const sockets: FakeSocket[] = [];
  const statuses: unknown[] = [];
  const handled: unknown[] = [];
  let current = settings;
  const sessionsStub = {
    handle: async (m: unknown) => void handled.push(m),
    closeAll: vi.fn(async () => {}),
    setFeatures: vi.fn(),
  } as unknown as BridgeSessions;
  const c = new BridgeConnection({
    settings: async () => current,
    sessions: sessionsStub,
    tools: () => [{ name: 'read', description: 'Read', inputSchema: { type: 'object' }, readOnly: true }],
    socket: url => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket;
    },
    status: s => statuses.push(s),
    extensionVersion: '0.3.0',
    browser: 'chrome',
  });
  return { c, sockets, statuses, handled, sessionsStub, set: (s: BridgeSettings) => (current = s) };
}

const TOKEN = 'a'.repeat(43);

describe('BridgeConnection', () => {
  it('stays off until enabled with a token', async () => {
    const { c, sockets, statuses } = connection({ enabled: false, token: TOKEN, port: 47811 });
    await c.sync();
    expect(sockets).toHaveLength(0);
    expect(statuses).toEqual([{ state: 'off' }]);
  });

  it('says hello with the token and tools, serves messages after welcome, and answers pings', async () => {
    const { c, sockets, statuses, handled } = connection({ enabled: true, token: TOKEN, port: 50000 });
    await c.sync();
    const socket = sockets[0];
    expect(socket.url).toBe('ws://127.0.0.1:50000/bridge');
    socket.open();
    expect(socket.sent[0]).toMatchObject({ type: 'hello', protocol: 1, token: TOKEN, browser: 'chrome' });
    socket.receive({ type: 'session.open', session: 's' });
    expect(handled).toHaveLength(0);
    socket.receive({ type: 'welcome', protocol: 1 });
    expect(c.connected).toBe(true);
    expect(statuses.at(-1)).toEqual({ state: 'connected' });
    socket.receive({ type: 'session.open', session: 's' });
    socket.receive({ type: 'ping' });
    expect(handled).toHaveLength(1);
    expect(socket.sent.at(-1)).toEqual({ type: 'pong' });
  });

  it('pings while connected', async () => {
    vi.useFakeTimers();
    try {
      const { c, sockets } = connection({ enabled: true, token: TOKEN, port: 47811 });
      await c.sync();
      sockets[0].open();
      sockets[0].receive({ type: 'welcome', protocol: 1 });
      await vi.advanceTimersByTimeAsync(PING_MS + 10);
      expect(sockets[0].sent.at(-1)).toEqual({ type: 'ping' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries with a growing pause when the program is not running', async () => {
    vi.useFakeTimers();
    try {
      const { c, sockets, statuses } = connection({ enabled: true, token: TOKEN, port: 47811 });
      await c.sync();
      sockets[0].drop(1006);
      expect(statuses.at(-1)).toEqual({ state: 'unreachable' });
      await vi.advanceTimersByTimeAsync(1000);
      expect(sockets).toHaveLength(2);
      sockets[1].drop(1006);
      await vi.advanceTimersByTimeAsync(1000);
      expect(sockets).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1000);
      expect(sockets).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops trying when refused, until the settings change', async () => {
    const { c, sockets, statuses, sessionsStub, set } = connection({ enabled: true, token: TOKEN, port: 47811 });
    await c.sync();
    sockets[0].open();
    sockets[0].drop(4401);
    expect(statuses.at(-1)).toEqual({ state: 'refused', detail: 'token' });
    expect(sessionsStub.closeAll).toHaveBeenCalled();
    await c.sync();
    expect(sockets).toHaveLength(1);
    set({ enabled: true, token: 'b'.repeat(43), port: 47811 });
    await c.sync();
    expect(sockets).toHaveLength(2);
  });

  it('closes the socket when the bridge is turned off', async () => {
    const { c, sockets, statuses, set } = connection({ enabled: true, token: TOKEN, port: 47811 });
    await c.sync();
    sockets[0].open();
    set({ enabled: false, token: TOKEN, port: 47811 });
    await c.sync();
    expect(sockets[0].closedWith).toBe(1000);
    expect(statuses.at(-1)).toEqual({ state: 'off' });
  });
});
