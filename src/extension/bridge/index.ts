// The MCP bridge in the worker (nanobrowser#381): Chrome's side of BridgeConnection and BridgeSessions. The RunManager
// gives each outside client its conversation, cards and Stop. Listener registration stays synchronous at worker
// start. Nothing connects until the user turns the bridge on in Settings → Outside agents.
import type { RunManager } from '../run-manager';
import { BridgeConnection, type BridgeSocket } from './connection';
import { BridgeSessions, bridgeTools } from './sessions';
import { bridgeStatusStorage, bridgeStorage } from '@src/store/bridge';
import type { BridgeClient, BridgeStatus } from '@src/store/bridge';

/** The alarm that wakes the worker to reconnect while the bridge is on and the program was not reachable. */
const ALARM = 'nb-bridge';

export function startBridge(runs: RunManager): void {
  let clients: BridgeClient[] = [];
  let last: Omit<BridgeStatus, 'clients' | 'at'> = { state: 'off' };
  const report = () => void bridgeStatusStorage.set({ ...last, clients, at: Date.now() }).catch(() => {});

  let connection: BridgeConnection | null = null;
  const sessions = new BridgeSessions({
    host: {
      open: (client, hooks, adopt) => runs.openOutside(client, hooks, adopt),
      takeContext: conversationId => runs.takeContextOutside(conversationId),
      close: conversationId => runs.closeOutside(conversationId),
      note: (conversationId, text) => runs.noteOutside(conversationId, text),
      transcript: (conversationId, entries) => runs.transcriptOutside(conversationId, entries),
      reuseTab: (conversationId, url) => runs.reuseTabOutside(conversationId, url),
      follow: (conversationId, tabId) => runs.followOutside(conversationId, tabId),
      call: (conversationId, delta) => runs.outsideCall(conversationId, delta),
      terminal: (conversationId, busy) => runs.outsideTerminal(conversationId, busy),
    },
    send: message => connection?.send(message),
    onClients: list => {
      clients = list;
      report();
    },
  });

  connection = new BridgeConnection({
    settings: () => bridgeStorage.get(),
    sessions,
    tools: bridgeTools,
    socket: url => new WebSocket(url) as unknown as BridgeSocket,
    status: status => {
      last = status;
      report();
      runs.bridgeChanged();
      if (status.state === 'off') void chrome.alarms?.clear(ALARM);
      else void chrome.alarms?.create(ALARM, { periodInMinutes: 0.5 });
    },
    extensionVersion: chrome.runtime.getManifest().version,
    browser: /\bEdg\//.test(navigator.userAgent) ? 'edge' : 'chrome',
  });

  runs.bridge = {
    connected: () => last.state === 'connected',
    connect: conversationId => sessions.connect(conversationId),
    cancel: conversationId => sessions.cancel(conversationId),
    waiting: conversationId => sessions.waiting(conversationId),
  };

  bridgeStorage.subscribe(() => void connection?.sync());
  chrome.alarms?.onAlarm.addListener(alarm => {
    if (alarm.name === ALARM) void connection?.sync();
  });
  void connection.sync();
}
