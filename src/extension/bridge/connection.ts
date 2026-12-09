// The MCP bridge's connection: when the user has turned the bridge on, the worker opens a WebSocket to the local bridge
// program on 127.0.0.1, presents the pairing token in its first message, and serves the program's calls through
// BridgeSessions. It reconnects with a growing pause when the program is not running, and stops trying when the
// program refuses the token or the extension, until the user changes the settings. A ping every 20 s keeps the worker
// awake while connected.
import {
  BRIDGE_MAX_FRAME,
  BRIDGE_PROTOCOL,
  CLOSE_REFUSED,
  parseProgramMessage,
  type BridgeTool,
  type ExtensionMessage,
} from './protocol';
import type { BridgeSessions } from './sessions';
import type { BridgeSettings, BridgeStatus } from '@src/store/bridge';

export const PING_MS = 20_000;
export const RETRY_MIN_MS = 1_000;
export const RETRY_MAX_MS = 30_000;

/** The part of WebSocket the connection uses, so tests can pass a fake. */
export interface BridgeSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

const OPEN = 1;

export interface BridgeConnectionDeps {
  settings: () => Promise<BridgeSettings>;
  sessions: BridgeSessions;
  tools: () => BridgeTool[];
  socket: (url: string) => BridgeSocket;
  status: (status: Omit<BridgeStatus, 'clients' | 'at'>) => void;
  extensionVersion: string;
  browser: 'chrome' | 'edge';
  timers?: {
    setTimeout: (fn: () => void, ms: number) => unknown;
    clearTimeout: (handle: unknown) => void;
    setInterval: (fn: () => void, ms: number) => unknown;
    clearInterval: (handle: unknown) => void;
  };
}

/** Why the program refused the extension, in words for the settings page. */
export function refusalReason(code: number): string | null {
  switch (code) {
    case CLOSE_REFUSED.token:
      return 'token';
    case CLOSE_REFUSED.origin:
      return 'extension';
    case CLOSE_REFUSED.protocol:
      return 'protocol';
    default:
      return null;
  }
}

export class BridgeConnection {
  #socket: BridgeSocket | null = null;
  #key = '';
  #refusedKey = '';
  #welcomed = false;
  #retryMs = RETRY_MIN_MS;
  #retryTimer: unknown = null;
  #pingTimer: unknown = null;
  readonly #timers: NonNullable<BridgeConnectionDeps['timers']>;

  constructor(private readonly deps: BridgeConnectionDeps) {
    this.#timers = deps.timers ?? {
      setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
      clearTimeout: handle => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
      setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
      clearInterval: handle => globalThis.clearInterval(handle as ReturnType<typeof setInterval>),
    };
  }

  get connected(): boolean {
    return this.#welcomed && this.#socket?.readyState === OPEN;
  }

  /** Bring the connection in line with the settings: on settings change, on worker start and on the alarm. */
  async sync(): Promise<void> {
    const settings = await this.deps.settings();
    const key = settings.enabled && settings.token ? `${settings.port}:${settings.token}` : '';
    if (key !== this.#key) {
      this.#key = key;
      this.#retryMs = RETRY_MIN_MS;
      this.#disconnect();
    }
    if (!key) {
      this.deps.status({ state: 'off' });
      return;
    }
    if (key === this.#refusedKey || this.#socket || this.#retryTimer) return;
    this.#connect(settings);
  }

  /** Send a message to the program; a frame too large to send becomes an error result. */
  send(message: ExtensionMessage): void {
    const socket = this.#socket;
    if (!socket || socket.readyState !== OPEN) return;
    let frame = JSON.stringify(message);
    if (frame.length > BRIDGE_MAX_FRAME && message.type === 'result') {
      frame = JSON.stringify({
        type: 'result',
        id: message.id,
        ok: false,
        error: { code: 'TOO_LARGE', message: 'The result is too large to send; ask for less (a region or a ref).' },
      });
    }
    socket.send(frame);
  }

  #connect(settings: BridgeSettings): void {
    const key = this.#key;
    this.deps.status({ state: 'connecting' });
    const socket = this.deps.socket(`ws://127.0.0.1:${settings.port}/bridge`);
    this.#socket = socket;
    this.#welcomed = false;
    socket.onopen = () => {
      this.send({
        type: 'hello',
        protocol: BRIDGE_PROTOCOL,
        token: settings.token,
        extensionVersion: this.deps.extensionVersion,
        browser: this.deps.browser,
        tools: this.deps.tools(),
      });
    };
    socket.onmessage = event => {
      const message = parseProgramMessage(event.data);
      if (!message || this.#socket !== socket) return;
      if (message.type === 'welcome') {
        if (message.protocol !== BRIDGE_PROTOCOL) {
          socket.close(1002, 'protocol');
          return;
        }
        this.#welcomed = true;
        this.#retryMs = RETRY_MIN_MS;
        this.deps.sessions.setFeatures(message.features);
        this.deps.status({ state: 'connected' });
        this.#pingTimer = this.#timers.setInterval(() => this.send({ type: 'ping' }), PING_MS);
        return;
      }
      if (!this.#welcomed) return;
      if (message.type === 'ping') return this.send({ type: 'pong' });
      if (message.type === 'pong') return;
      void this.deps.sessions.handle(message);
    };
    socket.onerror = () => undefined;
    socket.onclose = event => {
      if (this.#socket !== socket) return;
      this.#socket = null;
      this.#welcomed = false;
      this.#stopPing();
      void this.deps.sessions.closeAll();
      const refused = refusalReason(event.code);
      if (refused) {
        this.#refusedKey = key;
        this.deps.status({ state: 'refused', detail: refused });
        return;
      }
      this.deps.status({ state: 'unreachable' });
      this.#scheduleRetry();
    };
  }

  #scheduleRetry(): void {
    if (this.#retryTimer || !this.#key) return;
    const wait = this.#retryMs;
    this.#retryMs = Math.min(this.#retryMs * 2, RETRY_MAX_MS);
    this.#retryTimer = this.#timers.setTimeout(() => {
      this.#retryTimer = null;
      void this.sync();
    }, wait);
  }

  #stopPing(): void {
    if (this.#pingTimer !== null) this.#timers.clearInterval(this.#pingTimer);
    this.#pingTimer = null;
  }

  #disconnect(): void {
    if (this.#retryTimer !== null) this.#timers.clearTimeout(this.#retryTimer);
    this.#retryTimer = null;
    this.#refusedKey = '';
    this.#stopPing();
    const socket = this.#socket;
    this.#socket = null;
    this.#welcomed = false;
    if (socket) {
      socket.onclose = null;
      socket.close(1000, 'settings changed');
      void this.deps.sessions.closeAll();
    }
  }
}
