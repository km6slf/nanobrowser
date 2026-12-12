// What an outside agent's conversation shows (Recent tasks, the panel, the badge, the border): the agent's own state,
// worked out from what the extension sees (its browser calls, the cards it opened) and what the bridge program says
// about its terminal (when a turn starts and ends).
import type { RunStatus } from '@src/store/types';

/** How long the conversation stays running after the terminal says the turn ended. */
export const OUTSIDE_IDLE_MS = 1_000;
/** The same pause when the terminal does not say when its turns end: only the gaps between browser calls tell. */
export const OUTSIDE_IDLE_GUESS_MS = 4_000;

export interface OutsideActivity {
  /** Cards open in the conversation. */
  cards: number;
  /** Browser calls in progress. */
  calls: number;
  /** Whether the terminal works on a turn; null while the program does not say. */
  terminal: boolean | null;
}

/** Awaiting the user while a card is open; running while a call is in progress or the terminal works; else idle. */
export function outsideStatus(a: OutsideActivity): RunStatus {
  if (a.cards > 0) return 'awaiting_user';
  if (a.calls > 0 || a.terminal === true) return 'running';
  return 'idle';
}

/** The pause before idle shows. */
export function idlePause(terminal: boolean | null): number {
  return terminal === null ? OUTSIDE_IDLE_GUESS_MS : OUTSIDE_IDLE_MS;
}
