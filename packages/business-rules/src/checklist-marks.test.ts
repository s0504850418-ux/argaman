import { describe, expect, it } from 'vitest';

import {
  CLIENT_MARK_MAX_AGE_DAYS,
  CLIENT_MARK_MAX_FUTURE_MINUTES,
  isPlausibleClientInstant,
  resolveMarkedAt,
} from './checklist-marks.ts';

/**
 * The device-timestamp plausibility rule (round 2c part ד.8): a checklist
 * mark carries the device's time when that time can be believed, and the
 * server's otherwise. The boundaries are the rule, so each is tested on both
 * of its sides.
 */

const NOW = new Date('2026-09-30T12:00:00.000Z');

const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000).toISOString();
const days = (n: number) => new Date(NOW.getTime() + n * 24 * 3_600_000).toISOString();

describe('isPlausibleClientInstant', () => {
  it('accepts a moment just past, which is the normal case', () => {
    expect(isPlausibleClientInstant(minutes(-3), NOW)).toBe(true);
  });

  it('accepts clock skew up to ten minutes ahead, and refuses beyond it', () => {
    expect(isPlausibleClientInstant(minutes(CLIENT_MARK_MAX_FUTURE_MINUTES), NOW)).toBe(true);
    expect(isPlausibleClientInstant(minutes(CLIENT_MARK_MAX_FUTURE_MINUTES + 1), NOW)).toBe(false);
  });

  it('accepts a queued mark up to thirty days old, and refuses beyond it', () => {
    expect(isPlausibleClientInstant(days(-CLIENT_MARK_MAX_AGE_DAYS), NOW)).toBe(true);
    expect(isPlausibleClientInstant(days(-(CLIENT_MARK_MAX_AGE_DAYS + 1)), NOW)).toBe(false);
  });

  it('refuses text that does not parse as an instant', () => {
    for (const raw of ['', 'עכשיו', 'not-a-date']) {
      expect(isPlausibleClientInstant(raw, NOW)).toBe(false);
    }
  });
});

describe('resolveMarkedAt', () => {
  it('uses the device instant when it is plausible', () => {
    const device = minutes(-5);
    expect(resolveMarkedAt(device, NOW).toISOString()).toBe(device);
  });

  it('falls back to the server clock when the device instant is implausible', () => {
    expect(resolveMarkedAt(days(2), NOW)).toBe(NOW);
    expect(resolveMarkedAt('garbage', NOW)).toBe(NOW);
  });

  it('falls back to the server clock when no device instant was sent', () => {
    expect(resolveMarkedAt(null, NOW)).toBe(NOW);
    expect(resolveMarkedAt(undefined, NOW)).toBe(NOW);
  });
});
