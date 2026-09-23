import { describe, expect, it } from 'vitest';

import type { IsoDate } from '@argaman/shared-types';

import {
  addDaysToIsoDate,
  addMonthsToIsoDate,
  businessDate,
  businessLocalToInstant,
  businessMonthBounds,
  daysBetweenIsoDates,
  isBusinessDay,
  isValidIsoDate,
  isoDateDayOfWeek,
  toBusinessLocal,
} from './time.ts';

/**
 * Doc 2 section 7 requires correct handling of the summer/winter clock change,
 * so the tests deliberately straddle it. Israel moves to daylight time on the
 * Friday before the last Sunday of March and back on the last Sunday of
 * October, which means the same wall-clock time maps to a different UTC
 * instant either side of those dates.
 */

describe('business-local conversion', () => {
  it('reads winter time as UTC+2', () => {
    const local = toBusinessLocal(new Date('2026-01-15T10:00:00Z'));
    expect(local).toMatchObject({ year: 2026, month: 1, day: 15, hour: 12 });
  });

  it('reads summer time as UTC+3', () => {
    const local = toBusinessLocal(new Date('2026-07-15T10:00:00Z'));
    expect(local).toMatchObject({ year: 2026, month: 7, day: 15, hour: 13 });
  });

  it('gives the local calendar date, not the UTC one', () => {
    // 22:30 UTC on 14 January is already 00:30 on 15 January in Jerusalem.
    expect(businessDate(new Date('2026-01-14T22:30:00Z'))).toBe('2026-01-15');
  });

  it('handles midnight without reporting hour 24', () => {
    const local = toBusinessLocal(new Date('2026-01-14T22:00:00Z'));
    expect(local.hour).toBe(0);
    expect(local.day).toBe(15);
  });
});

describe('wall clock to instant', () => {
  it('resolves 16:00 in winter to 14:00 UTC', () => {
    const instant = businessLocalToInstant('2026-01-15' as IsoDate, 16, 0, 0);
    expect(instant.toISOString()).toBe('2026-01-15T14:00:00.000Z');
  });

  it('resolves 16:00 in summer to 13:00 UTC', () => {
    const instant = businessLocalToInstant('2026-07-15' as IsoDate, 16, 0, 0);
    expect(instant.toISOString()).toBe('2026-07-15T13:00:00.000Z');
  });

  it('resolves the same wall clock differently either side of the spring change', () => {
    // The cancellation cutoff is a wall-clock time, so these must not be equal
    // modulo whole days. A fixed offset would make them so.
    const before = businessLocalToInstant('2026-03-25' as IsoDate, 16, 0, 0);
    const after = businessLocalToInstant('2026-04-01' as IsoDate, 16, 0, 0);
    const wholeWeek = 7 * 86_400_000;
    expect(after.getTime() - before.getTime()).toBe(wholeWeek - 3_600_000);
  });

  it('round-trips through the local reading', () => {
    for (const date of ['2026-01-15', '2026-03-27', '2026-07-15', '2026-10-25'] as IsoDate[]) {
      const instant = businessLocalToInstant(date, 16, 30, 0);
      const local = toBusinessLocal(instant);
      expect(`${local.hour}:${local.minute}`).toBe('16:30');
      expect(businessDate(instant)).toBe(date);
    }
  });
});

describe('the business month', () => {
  it('turns over at midnight in Jerusalem, not at midnight UTC', () => {
    // 21:30 UTC on 30 September is already 00:30 on 1 October in Jerusalem
    // (summer time, UTC+3): the month is October.
    expect(businessMonthBounds(new Date('2026-09-30T21:30:00Z'))).toEqual({
      from: '2026-10-01',
      to: '2026-10-31',
    });
    // And 22:30 UTC on 31 January is 00:30 on 1 February (winter, UTC+2).
    expect(businessMonthBounds(new Date('2026-01-31T22:30:00Z'))).toEqual({
      from: '2026-02-01',
      to: '2026-02-28',
    });
  });

  it('knows the length of every month, leap February included', () => {
    expect(businessMonthBounds(new Date('2028-02-10T12:00:00Z')).to).toBe('2028-02-29');
    expect(businessMonthBounds(new Date('2026-04-10T12:00:00Z')).to).toBe('2026-04-30');
    expect(businessMonthBounds(new Date('2026-12-10T12:00:00Z')).to).toBe('2026-12-31');
  });
});

describe('date arithmetic', () => {
  it('adds and subtracts days across a month boundary', () => {
    expect(addDaysToIsoDate('2026-01-31' as IsoDate, 1)).toBe('2026-02-01');
    expect(addDaysToIsoDate('2026-03-01' as IsoDate, -1)).toBe('2026-02-28');
  });

  it('handles a leap year', () => {
    expect(addDaysToIsoDate('2028-02-28' as IsoDate, 1)).toBe('2028-02-29');
    expect(addDaysToIsoDate('2026-02-28' as IsoDate, 1)).toBe('2026-03-01');
  });

  it('clamps when adding months to a long month', () => {
    // Six months from 31 August must not roll into March.
    expect(addMonthsToIsoDate('2026-01-31' as IsoDate, 1)).toBe('2026-02-28');
    expect(addMonthsToIsoDate('2026-08-31' as IsoDate, 6)).toBe('2027-02-28');
  });

  it('adds the six-month generation horizon', () => {
    expect(addMonthsToIsoDate('2026-03-10' as IsoDate, 6)).toBe('2026-09-10');
  });

  it('counts whole days between dates, in both directions', () => {
    expect(daysBetweenIsoDates('2026-03-10' as IsoDate, '2026-03-17' as IsoDate)).toBe(7);
    expect(daysBetweenIsoDates('2026-03-17' as IsoDate, '2026-03-10' as IsoDate)).toBe(-7);
    expect(daysBetweenIsoDates('2026-03-10' as IsoDate, '2026-03-10' as IsoDate)).toBe(0);
  });

  it('counts days across the clock change without gaining or losing one', () => {
    // A naive millisecond division gives 6.958 days here and floors to 6.
    expect(daysBetweenIsoDates('2026-03-25' as IsoDate, '2026-04-01' as IsoDate)).toBe(7);
    expect(daysBetweenIsoDates('2026-10-22' as IsoDate, '2026-10-29' as IsoDate)).toBe(7);
  });
});

describe('business days', () => {
  it('treats Sunday to Thursday as working days', () => {
    expect(isoDateDayOfWeek('2026-03-08' as IsoDate)).toBe(0);
    expect(isBusinessDay('2026-03-08' as IsoDate)).toBe(true);
    expect(isBusinessDay('2026-03-12' as IsoDate)).toBe(true);
  });

  it('treats Friday and Saturday as non-working days', () => {
    expect(isBusinessDay('2026-03-13' as IsoDate)).toBe(false);
    expect(isBusinessDay('2026-03-14' as IsoDate)).toBe(false);
  });
});

describe('date validation', () => {
  it('accepts a real date', () => {
    expect(isValidIsoDate('2026-02-28')).toBe(true);
    expect(isValidIsoDate('2028-02-29')).toBe(true);
  });

  it('rejects a date that does not exist', () => {
    expect(isValidIsoDate('2026-02-30')).toBe(false);
    expect(isValidIsoDate('2026-13-01')).toBe(false);
    expect(isValidIsoDate('2026-3-1')).toBe(false);
    expect(isValidIsoDate('not a date')).toBe(false);
  });
});
