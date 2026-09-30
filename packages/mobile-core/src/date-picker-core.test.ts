import { describe, expect, it } from 'vitest';

import {
  HEBREW_WEEKDAYS,
  PICKER_HOURS,
  PICKER_MINUTES,
  initialCursor,
  isoInBounds,
  isoOf,
  monthGrid,
  monthTitle,
  nearestMinuteStep,
  shiftMonth,
  splitHhMm,
} from './date-picker-core.ts';

/**
 * The app's own date picker (round 2c principle 11): Hebrew, Sunday-first
 * weeks, the wire formats unchanged. The grid is pure arithmetic, so the
 * calendar's correctness is proven here without a native runtime.
 */

describe('the month grid', () => {
  it('is Sunday-first with the Hebrew week', () => {
    expect(HEBREW_WEEKDAYS[0]).toBe('א׳');
    expect(HEBREW_WEEKDAYS).toHaveLength(7);
  });

  it('lays October 2026 out from Thursday with 31 days', () => {
    // 1 October 2026 is a Thursday: four leading blanks in a Sunday-first week.
    const weeks = monthGrid({ year: 2026, month: 9 });
    expect(weeks[0]).toEqual([null, null, null, null, 1, 2, 3]);
    const days = weeks.flat().filter((day) => day !== null);
    expect(days).toHaveLength(31);
    expect(days[30]).toBe(31);
    for (const week of weeks) expect(week).toHaveLength(7);
  });

  it('handles a February that starts on Sunday with no leading blanks', () => {
    // 1 February 2026 is a Sunday.
    const weeks = monthGrid({ year: 2026, month: 1 });
    expect(weeks[0]?.[0]).toBe(1);
    expect(weeks.flat().filter((day) => day !== null)).toHaveLength(28);
  });

  it('shifts across a year boundary in both directions', () => {
    expect(shiftMonth({ year: 2026, month: 11 }, 1)).toEqual({ year: 2027, month: 0 });
    expect(shiftMonth({ year: 2026, month: 0 }, -1)).toEqual({ year: 2025, month: 11 });
  });

  it('titles the month in Hebrew', () => {
    expect(monthTitle({ year: 2026, month: 9 })).toBe('אוקטובר 2026');
  });
});

describe('bounds and the opening month', () => {
  it('compares ISO dates as strings', () => {
    expect(isoInBounds('2026-10-06', '2026-10-01', '2026-10-31')).toBe(true);
    expect(isoInBounds('2026-09-30', '2026-10-01', undefined)).toBe(false);
    expect(isoInBounds('2026-11-01', undefined, '2026-10-31')).toBe(false);
  });

  it('opens on the chosen date, otherwise on today nudged into the bounds', () => {
    const today = new Date(2026, 8, 30);
    expect(initialCursor('2026-10-06', today)).toEqual({ year: 2026, month: 9 });
    expect(initialCursor('', today)).toEqual({ year: 2026, month: 8 });
    expect(initialCursor('', today, '2026-11-01')).toEqual({ year: 2026, month: 10 });
    expect(initialCursor('', today, undefined, '2026-06-30')).toEqual({ year: 2026, month: 5 });
  });

  it('writes the wire format with padding', () => {
    expect(isoOf(2026, 0, 5)).toBe('2026-01-05');
  });
});

describe('the time picker vocabulary', () => {
  it('offers every hour and five-minute step, zero-padded', () => {
    expect(PICKER_HOURS).toHaveLength(24);
    expect(PICKER_HOURS[0]).toBe('00');
    expect(PICKER_HOURS[23]).toBe('23');
    expect(PICKER_MINUTES).toEqual([
      '00',
      '05',
      '10',
      '15',
      '20',
      '25',
      '30',
      '35',
      '40',
      '45',
      '50',
      '55',
    ]);
  });

  it('splits a valid value and falls back otherwise', () => {
    expect(splitHhMm('09:30', '08:00')).toEqual({ hour: '09', minute: '30' });
    expect(splitHhMm('', '08:00')).toEqual({ hour: '08', minute: '00' });
  });

  it('shows an off-step minute on its nearest step', () => {
    expect(nearestMinuteStep('32')).toBe('30');
    expect(nearestMinuteStep('58')).toBe('55');
    expect(nearestMinuteStep('00')).toBe('00');
  });
});
