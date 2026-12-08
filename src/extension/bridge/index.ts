// The MCP bridge in the worker (nanobrowser#381): Chrome's side of BridgeConnection and BridgeSessions. Listener
// registration stays synchronous at worker start. Nothing connects until the user turns the bridge on in Settings →
// Outside agents.
import { addPromptRoute, controllerReady } from '../layer';
import { Permissions } from '../permissions';
import { BridgeConnection, type BridgeSocket } from './connection';
import { BRIDGE_PROMPT, BridgeSessions, bridgeTools } from './sessions';
import { bridgeStatusStorage, bridgeStorage } from '@src/store/bridge';
import type { BridgeClient, BridgeStatus } from '@src/store/bridge';

/** The alarm that wakes the worker to reconnect while the bridge is on and the program was not reachable. */
const ALARM = 'nb-bridge';

const permissions = new Permissions();
let clients: BridgeClient[] = [];
let last: Omit<BridgeStatus, 'clients' | 'at'> = { state: 'off' };

function report(): void {
  void bridgeStatusStorage.set({ ...last, clients, at: Date.now() }).catch(() => {});
}

// Declared before use by the sessions' send.
let connection: BridgeConnection | null = null;

const sessions = new BridgeSessions({
  controller: () => controllerReady,
  blockedSites: () => permissions.blockedSites(),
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
    if (status.state === 'off') void chrome.alarms?.clear(ALARM);
    else void chrome.alarms?.create(ALARM, { periodInMinutes: 0.5 });
  },
  extensionVersion: chrome.runtime.getManifest().version,
  browser: /\bEdg\//.test(navigator.userAgent) ? 'edge' : 'chrome',
});

addPromptRoute({ owns: tabId => sessions.owns(tabId), prompt: BRIDGE_PROMPT });
permissions.onBlockedChange(() => void sessions.refreshPolicies());
bridgeStorage.subscribe(() => void connection?.sync());
chrome.alarms?.onAlarm.addListener(alarm => {
  if (alarm.name === ALARM) void connection?.sync();
});
void connection.sync();
