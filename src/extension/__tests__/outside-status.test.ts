import { describe, expect, it } from 'vitest';
import { OUTSIDE_IDLE_GUESS_MS, OUTSIDE_IDLE_MS, idlePause, outsideStatus } from '../bridge/outside-status';

describe('an outside agent’s status', () => {
  it('awaits the user while a card is open, whatever else is going on', () => {
    expect(outsideStatus({ cards: 1, calls: 1, terminal: true })).toBe('awaiting_user');
    expect(outsideStatus({ cards: 1, calls: 0, terminal: false })).toBe('awaiting_user');
  });

  it('runs while a browser call is in progress or the terminal works on a turn', () => {
    expect(outsideStatus({ cards: 0, calls: 1, terminal: null })).toBe('running');
    expect(outsideStatus({ cards: 0, calls: 1, terminal: false })).toBe('running');
    expect(outsideStatus({ cards: 0, calls: 0, terminal: true })).toBe('running');
  });

  it('is idle otherwise', () => {
    expect(outsideStatus({ cards: 0, calls: 0, terminal: false })).toBe('idle');
    expect(outsideStatus({ cards: 0, calls: 0, terminal: null })).toBe('idle');
  });

  it('waits longer before idle when the terminal does not say when its turns end', () => {
    expect(idlePause(null)).toBe(OUTSIDE_IDLE_GUESS_MS);
    expect(idlePause(false)).toBe(OUTSIDE_IDLE_MS);
    expect(OUTSIDE_IDLE_GUESS_MS).toBeGreaterThan(OUTSIDE_IDLE_MS);
  });
});
