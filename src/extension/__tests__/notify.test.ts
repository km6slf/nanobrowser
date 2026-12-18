import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('chrome', {});
const { notificationId, tabOfNotificationId } = await import('../notify');

describe('notification ids', () => {
  it('carry the tab, so a click finds it without the worker’s memory', () => {
    expect(notificationId('outside-c1', 42)).toBe('outside-c1@tab42');
    expect(tabOfNotificationId('outside-c1@tab42')).toBe(42);
    expect(notificationId('done-c1', undefined)).toBe('done-c1');
    expect(tabOfNotificationId('done-c1')).toBeUndefined();
    expect(tabOfNotificationId('needs-p@tab1@tab7')).toBe(7);
  });
});
