import { describe, expect, it } from 'vitest';

import {
  formatInstant,
  formatInstantTime,
  formatIsoDate,
  formatIsoDateLong,
  formatLocalTime,
  formatMinutes,
} from './format.ts';

/**
 * The device's own timezone must never reach the screen.
 *
 * A technician's phone set to another timezone showing the wrong arrival hour
 * is the kind of defect that is discovered by somebody being late, so the
 * conversion goes through the business timezone rather than through
 * `toLocaleString`, and these cases hold it there — including across the
 * Israeli daylight-saving boundary, where the offset changes from +02:00 to
 * +03:00.
 */

describe('formatIsoDate', () => {
  it('reads a business date the way it is written in Israel', () => {
    expect(formatIsoDate('2026-03-01')).toBe('01/03/2026');
  });

  it('leaves an unrecognised value alone rather than rendering undefined', () => {
    expect(formatIsoDate('not-a-date')).toBe('not-a-date');
  });
});

describe('formatIsoDateLong', () => {
  it('names the weekday', () => {
    // 2026-03-01 is a Sunday.
    expect(formatIsoDateLong('2026-03-01')).toBe('יום ראשון, 01/03');
  });

  it('does not shift the day, whatever the device timezone is', () => {
    // Constructed in UTC and read in UTC; a date with no time of day cannot be
    // moved by an offset.
    expect(formatIsoDateLong('2026-01-01')).toBe('יום חמישי, 01/01');
  });
});

describe('formatLocalTime', () => {
  it('drops the seconds Postgres sends with a time column', () => {
    expect(formatLocalTime('09:00:00')).toBe('09:00');
  });
});

describe('formatInstant', () => {
  it('shows winter time as +02:00', () => {
    expect(formatInstant('2026-01-15T12:00:00.000Z')).toBe('15/01 14:00');
  });

  it('shows summer time as +03:00', () => {
    expect(formatInstant('2026-07-15T12:00:00.000Z')).toBe('15/07 15:00');
  });

  it('rolls the date over when the local hour crosses midnight', () => {
    // 22:30Z in winter is 00:30 the next day in Israel.
    expect(formatInstant('2026-01-15T22:30:00.000Z')).toBe('16/01 00:30');
  });

  it('renders a missing timestamp as a dash rather than as Invalid Date', () => {
    expect(formatInstant(null)).toBe('—');
    expect(formatInstant('')).toBe('—');
    expect(formatInstant('nonsense')).toBe('—');
  });
});

describe('formatInstantTime', () => {
  it('gives just the wall-clock time', () => {
    expect(formatInstantTime('2026-07-15T05:05:00.000Z')).toBe('08:05');
  });
});

describe('formatMinutes', () => {
  it('reads a planned visit length as a person would say it', () => {
    expect(formatMinutes(45)).toBe('45 דקות');
    expect(formatMinutes(60)).toBe('שעה');
    expect(formatMinutes(90)).toBe('שעה וחצי');
    expect(formatMinutes(180)).toBe('3 שעות');
    expect(formatMinutes(150)).toBe('2 שעות וחצי');
    expect(formatMinutes(200)).toBe('3 שעות ו-20 דקות');
  });
});
