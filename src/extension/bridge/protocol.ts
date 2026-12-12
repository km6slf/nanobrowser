// The MCP bridge's wire protocol between this extension and the local bridge program (nanobrowser#381). The extension
// opens the WebSocket; every frame is one JSON object. What the program sends is checked here before anything acts on
// it, and anything unexpected is dropped.
import { z } from 'zod';

export const BRIDGE_PROTOCOL = 1;
/** Largest frame either side sends: a full-page screenshot fits. */
export const BRIDGE_MAX_FRAME = 4 * 1024 * 1024;
/** A call waits at most this long unless the program asks for less. */
export const BRIDGE_DEFAULT_DEADLINE_MS = 30_000;
export const BRIDGE_MAX_DEADLINE_MS = 15 * 60_000;

/** Close codes the program uses when it refuses the extension. */
export const CLOSE_REFUSED = { origin: 4403, token: 4401, protocol: 4426, timeout: 4408 } as const;

const id = z.string().min(1).max(64);

/** Longest message the user can send from the panel to an outside agent's terminal. */
export const BRIDGE_MAX_PROMPT = 20_000;
/** Longest text of one transcript entry. */
export const BRIDGE_MAX_TRANSCRIPT = 64_000;

/** One message of the outside agent's own conversation: the user's words in the terminal, or the agent's reply. */
const TranscriptEntrySchema = z.object({
  id: z.string().min(1).max(128),
  role: z.enum(['user', 'assistant']),
  text: z.string().max(BRIDGE_MAX_TRANSCRIPT),
});
export type TranscriptEntry = z.infer<typeof TranscriptEntrySchema>;

export const ProgramMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('welcome'),
    protocol: z.number().int(),
    /** What the program offers beyond tool calls: 'transcript', 'prompt', 'activity'. */
    features: z.array(z.string().max(32)).max(16).default([]),
  }),
  z.object({ type: z.literal('ping') }),
  z.object({ type: z.literal('pong') }),
  z.object({ type: z.literal('session.open'), session: id, client: z.string().max(80).default('client') }),
  z.object({ type: z.literal('session.close'), session: id }),
  z.object({
    type: z.literal('call'),
    id,
    session: id,
    tool: z.string().min(1).max(64),
    args: z.record(z.string(), z.unknown()).default({}),
    deadlineMs: z.number().int().positive().max(BRIDGE_MAX_DEADLINE_MS).default(BRIDGE_DEFAULT_DEADLINE_MS),
  }),
  z.object({ type: z.literal('cancel'), id }),
  /** The outside agent's conversation in its terminal, for the session's conversation here. Shown, never run. */
  z.object({ type: z.literal('transcript'), session: id, entries: z.array(TranscriptEntrySchema).max(200) }),
  /** The agent's terminal started (busy) or finished a turn: the session's conversation shows running or idle. */
  z.object({ type: z.literal('activity'), session: id, busy: z.boolean() }),
  /** Whether a message the user typed here reached the agent's terminal. */
  z.object({ type: z.literal('prompt.result'), id, ok: z.boolean(), message: z.string().max(500).optional() }),
]);
export type ProgramMessage = z.infer<typeof ProgramMessageSchema>;

/** A frame from the program, or null for anything that is not a known, well-formed message. */
export function parseProgramMessage(data: unknown): ProgramMessage | null {
  if (typeof data !== 'string' || data.length > BRIDGE_MAX_FRAME) return null;
  let json: unknown;
  try {
    json = JSON.parse(data);
  } catch {
    return null;
  }
  const parsed = ProgramMessageSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

export interface BridgeTool {
  name: string;
  description: string;
  inputSchema: unknown;
  readOnly: boolean;
}

export type ResultContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: 'image/png' };

export type ExtensionMessage =
  | {
      type: 'hello';
      protocol: number;
      token: string;
      extensionVersion: string;
      browser: 'chrome' | 'edge';
      tools: BridgeTool[];
    }
  | { type: 'ping' }
  | { type: 'pong' }
  | { type: 'session.opened'; session: string }
  /** The user typed a message in the session's conversation, for the outside agent. */
  | { type: 'prompt'; id: string; session: string; text: string }
  /** Stop in the side panel: the program ends the agent's current turn in its terminal ('interrupt' feature). */
  | { type: 'interrupt'; session: string }
  | { type: 'progress'; id: string; state: 'awaiting_user'; card: 'approve' | 'user_step' }
  | { type: 'result'; id: string; ok: true; content: ResultContent[]; receipt?: unknown }
  | { type: 'result'; id: string; ok: false; error: { code: string; message: string } };
