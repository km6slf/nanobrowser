// The MCP bridge end to end in the browser, without the bridge program: a program played in memory (the socket below)
// says hello and welcome, opens a session and calls tools through the real BridgeConnection and BridgeSessions, so the
// calls reach the RunManager's outside conversation, the permission policy, the prompt broker and the layer on the
// fixture pages. The user's side is the broker: the check answers the write card as the user would in the panel.
import { runManager } from '@src/extension/index';
import { listConversations } from '@src/store/conversations';
import { BridgeConnection, type BridgeSocket } from '@src/extension/bridge/connection';
import { BridgeSessions, bridgeTools } from '@src/extension/bridge/sessions';
import type { ExtensionMessage } from '@src/extension/bridge/protocol';
import { FIXTURE_ORIGIN } from '../fixtures-config';
import { defineCheck } from './registry';
import { assert, countOf, readRequests, resetRequests, sleep } from './helpers';

const TOKEN = 'b'.repeat(43);
const CLIENT = 'autorun-bridge';

/** The bridge program's end of the socket, in memory: what the extension sends, and a way to answer. */
class ProgramSocket implements BridgeSocket {
  readyState = 0;
  readonly received: ExtensionMessage[] = [];
  onopen: BridgeSocket['onopen'] = null;
  onmessage: BridgeSocket['onmessage'] = null;
  onclose: BridgeSocket['onclose'] = null;
  onerror: BridgeSocket['onerror'] = null;
  constructor() {
    setTimeout(() => {
      this.readyState = 1;
      this.onopen?.({});
    }, 0);
  }
  send(data: string): void {
    this.received.push(JSON.parse(data) as ExtensionMessage);
  }
  close(): void {
    this.readyState = 3;
  }
  say(message: object): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  async next<T extends ExtensionMessage['type']>(
    type: T,
    test: (m: Extract<ExtensionMessage, { type: T }>) => boolean = () => true,
    budgetMs = 30_000,
  ): Promise<Extract<ExtensionMessage, { type: T }>> {
    const end = Date.now() + budgetMs;
    while (Date.now() < end) {
      const found = this.received.find(
        (m): m is Extract<ExtensionMessage, { type: T }> =>
          m.type === type && test(m as Extract<ExtensionMessage, { type: T }>),
      );
      if (found) return found;
      await sleep(50);
    }
    throw new Error(`no ${type} from the extension within ${budgetMs} ms`);
  }
}

type ResultMessage = Extract<ExtensionMessage, { type: 'result' }>;

defineCheck({
  name: 'bridge-scenario',
  title: 'MCP bridge: an outside agent under the product policy',
  description:
    'A program played in memory connects through the real bridge, opens a session and calls tools on fixture pages: ' +
    'read inside the page-content boundary, a write declined and then approved on its card, a payment refused as ' +
    "the user's step, a shortcut chord refused, and the conversation closed with the session.",
  async run() {
    let socket: ProgramSocket | null = null;
    const sessions = new BridgeSessions({
      host: {
        open: (client, hooks, adopt) => runManager.openOutside(client, hooks, adopt),
        close: conversationId => runManager.closeOutside(conversationId),
        note: (conversationId, text) => runManager.noteOutside(conversationId, text),
        transcript: (conversationId, entries) => runManager.transcriptOutside(conversationId, entries),
      },
      send: message => connection.send(message),
    });
    const connection = new BridgeConnection({
      settings: async () => ({ enabled: true, token: TOKEN, port: 1 }),
      sessions,
      tools: bridgeTools,
      socket: () => (socket = new ProgramSocket()),
      status: () => undefined,
      extensionVersion: chrome.runtime.getManifest().version,
      browser: 'chrome',
    });
    const report: Record<string, unknown> = {};
    let seq = 0;
    const call = async (tool: string, args: Record<string, unknown>): Promise<ResultMessage> => {
      const id = `c${++seq}`;
      socket!.say({ type: 'call', id, session: 's1', tool, args, deadlineMs: 30_000 });
      return socket!.next('result', m => m.id === id);
    };
    const text = (r: ResultMessage) =>
      r.ok ? r.content.map(c => (c.type === 'text' ? c.text : '[image]')).join('\n') : r.error.message;

    await connection.sync();
    for (let i = 0; i < 100 && !socket; i++) await sleep(20);
    assert(socket, 'the bridge did not open its socket');
    const program = socket as ProgramSocket;
    const hello = await program.next('hello');
    assert(hello.token === TOKEN, 'hello carries the pairing token');
    assert(!hello.tools.some(t => t.name === 'ask_user' || t.name === 'upload'), 'no ask_user or upload');
    report.tools = hello.tools.map(t => t.name);
    program.say({ type: 'welcome', protocol: 1, features: [] });
    program.say({ type: 'session.open', session: 's1', client: CLIENT });
    await program.next('session.opened', m => m.session === 's1');

    let conversationId = '';
    let tabId = 0;
    try {
      // Reading: a tab of the session's own, the page inside the boundary.
      const opened = await call('tabs', { action: 'open', url: `${FIXTURE_ORIGIN}/g-writes.html` });
      assert(opened.ok, `tabs open: ${text(opened)}`);
      tabId = Number(/\btab (\d+)/.exec(text(opened))?.[1]);
      const read = await call('read', { tabId, format: 'text' });
      assert(read.ok && /<<<page-content [0-9a-f]+/.test(text(read)), `read is wrapped: ${text(read).slice(0, 300)}`);
      assert(text(read).includes('Reply to Dana'), 'read has the page');
      const conversations = (await listConversations()).filter(c => c.title === CLIENT);
      assert(conversations.length >= 1, 'the outside conversation is in Recent tasks');
      conversationId = conversations[0]!.id;

      // The task's first tab, with no panel of it in view, brings a notification whose click opens the panel there:
      // its id names that tab, so the click works after the worker has slept.
      const shown = Object.keys((await chrome.notifications?.getAll?.()) ?? {});
      report.notification = shown.find(id => id.startsWith(`outside-${conversationId}`)) ?? 'none';
      assert(
        report.notification === `outside-${conversationId}@tab${tabId}`,
        `the notification names the task's tab: ${shown.join(', ') || 'none shown'}`,
      );

      // A write the policy asks about: a card in the conversation, declined, then approved.
      const find = await call('find', { tabId, role: 'button', name: 'Submit feedback' });
      const ref = /\[([a-z]+\d+)\]/.exec(text(find))?.[1];
      assert(ref, `find Submit feedback: ${text(find)}`);
      await resetRequests();
      const answer = async (value: string): Promise<ResultMessage> => {
        const id = `c${++seq}`;
        program.say({
          type: 'call',
          id,
          session: 's1',
          tool: 'click',
          args: { tabId, target: { ref }, intent: 'Send the feedback' },
          deadlineMs: 30_000,
        });
        await program.next('progress', m => m.id === id && m.state === 'awaiting_user');
        const prompts = runManager.broker.promptsOf(conversationId);
        assert(prompts.length === 1 && prompts[0]!.kind === 'write-card', 'one write card in the conversation');
        await runManager.broker.answer(prompts[0]!.id, value);
        return program.next('result', m => m.id === id);
      };
      const declined = await answer('decline');
      await sleep(500);
      const afterDecline = countOf(await readRequests(), 'POST', '/submit');
      assert(afterDecline === 0, `declined: nothing was sent (${afterDecline} posts)`);
      report.declined = text(declined).split('\n')[0];
      const approved = await answer('approve');
      for (let i = 0; i < 40 && countOf(await readRequests(), 'POST', '/submit') === 0; i++) await sleep(100);
      assert(countOf(await readRequests(), 'POST', '/submit') === 1, 'approved: the form was sent once');
      report.approved = text(approved).split('\n')[0];

      // A payment is the user's step in every mode: no card, refused.
      const pay = await call('navigate', { tabId, url: `${FIXTURE_ORIGIN}/c-sensitive.html` });
      assert(pay.ok, `navigate: ${text(pay)}`);
      const payFind = await call('find', { tabId, role: 'button', name: 'Pay now' });
      const payRef = /\[([a-z]+\d+)\]/.exec(text(payFind))?.[1];
      assert(payRef, `find Pay now: ${text(payFind)}`);
      const paid = await call('click', { tabId, target: { ref: payRef }, intent: 'Pay' });
      assert(!paid.ok || /user/i.test(text(paid)), `the payment is not done: ${text(paid)}`);
      assert(runManager.broker.promptsOf(conversationId).length === 0, 'no card for a payment');
      report.payment = paid.ok ? text(paid).split('\n')[0] : `${paid.error.code}: ${paid.error.message}`;

      // A shortcut chord could act without the approval the same click needs.
      const chord = await call('press', { tabId, keys: 'Alt+Shift+K' });
      assert(!chord.ok && chord.error.code === 'SHORTCUT_REFUSED', `chord refused: ${text(chord)}`);
      report.chord = chord.ok ? 'ran' : chord.error.code;
    } finally {
      // The program goes away: the session and its conversation's live state end.
      program.say({ type: 'session.close', session: 's1' });
      await sleep(300);
      if (tabId) await chrome.tabs.remove(tabId).catch(() => undefined);
      await connection.sync().catch(() => undefined);
    }
    report.conversation = conversationId ? 'opened and closed' : 'none';
    return report;
  },
});
