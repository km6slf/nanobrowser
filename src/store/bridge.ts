// Settings → Outside agents: the MCP bridge's pairing settings, and the worker's report of the bridge's state for the
// settings page. The bridge is off until the user turns it on; the token is what the local bridge program must present.
import { createStorage } from './storage';

/** The port the local bridge program listens on, on 127.0.0.1, unless the user changes it. */
export const BRIDGE_DEFAULT_PORT = 47811;

export interface BridgeSettings {
  enabled: boolean;
  /** 32 random bytes, base64url. Empty until the bridge is first turned on. */
  token: string;
  port: number;
}

export const DEFAULT_BRIDGE: BridgeSettings = { enabled: false, token: '', port: BRIDGE_DEFAULT_PORT };

/** A port a user may choose: a non-privileged TCP port. */
export function isBridgePort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1024 && value <= 65535;
}

/** Stored settings, with anything malformed replaced by its default. */
export function bridgeSettingsFrom(stored: unknown): BridgeSettings {
  const s = (stored ?? {}) as Partial<BridgeSettings>;
  return {
    enabled: s.enabled === true,
    token: typeof s.token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(s.token) ? s.token : '',
    port: isBridgePort(s.port) ? s.port : BRIDGE_DEFAULT_PORT,
  };
}

export const bridgeStorage = createStorage<BridgeSettings>('nb.bridge', DEFAULT_BRIDGE, {
  liveUpdate: true,
  merge: bridgeSettingsFrom,
});

/** A new pairing token: 32 random bytes as base64url without padding (43 characters). */
export function newBridgeToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export type BridgeState = 'off' | 'connecting' | 'connected' | 'refused' | 'unreachable';

export interface BridgeClient {
  session: string;
  client: string;
  since: number;
}

/** What the worker reports; kept in session storage, so it is gone when the browser closes. */
export interface BridgeStatus {
  state: BridgeState;
  /** Why the bridge program refused the connection (wrong token, another extension paired). */
  detail?: string;
  clients: BridgeClient[];
  at: number;
}

export const DEFAULT_BRIDGE_STATUS: BridgeStatus = { state: 'off', clients: [], at: 0 };

export const bridgeStatusStorage = createStorage<BridgeStatus>('nb.bridgeStatus', DEFAULT_BRIDGE_STATUS, {
  area: 'session',
  liveUpdate: true,
});
