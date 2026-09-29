import { describe, expect, it } from 'vitest';

import {
  addMinutesToLocalTime,
  formatAmount,
  formatInstant,
  formatInstantTime,
  formatIsoDate,
  formatIsoDateLong,
  formatLocalTime,
  formatMinutes,
  formatMoney,
  formatMonth,
  normaliseAmount,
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

describe('formatMonth', () => {
  it('names the month of a business date', () => {
    expect(formatMonth('2026-09-23')).toBe('ספטמבר 2026');
    expect(formatMonth('2026-12-31')).toBe('דצמבר 2026');
  });

  it('leaves anything that is not a date alone', () => {
    expect(formatMonth('2026-13-01')).toBe('2026-13-01');
    expect(formatMonth('soon')).toBe('soon');
  });
});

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

describe('formatMoney', () => {
  it('groups thousands and keeps both decimal places', () => {
    expect(formatMoney('1234.50')).toBe('₪1,234.50');
    expect(formatMoney('999.00')).toBe('₪999.00');
    expect(formatMoney('1234567.89')).toBe('₪1,234,567.89');
  });

  it('keeps a trailing zero that a number would have thrown away', () => {
    // 1234.50 as a JavaScript number formats as 1234.5, and an invoice that
    // says ₪1,234.5 looks like a typing mistake to the person paying it.
    expect(formatMoney('0.10')).toBe('₪0.10');
    expect(formatMoney('100.00')).toBe('₪100.00');
  });

  it('shows a credit balance as negative rather than as an amount owed', () => {
    // A site whose credit notes exceed what it owes has a negative balance,
    // and hiding the sign would tell the customer they owe money they do not.
    expect(formatMoney('-250.00')).toBe('₪-250.00');
  });

  it('leaves a value that is not a decimal alone', () => {
    expect(formatMoney('לא ידוע')).toBe('לא ידוע');
  });

  it('renders a missing amount as a dash', () => {
    expect(formatMoney(null)).toBe('—');
    expect(formatMoney('')).toBe('—');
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

/**
 * The other end of a visit's window on the day card (round 2b item 1): the
 * scheduled start plus the allocated route time, as a wall clock reads it.
 */
describe('addMinutesToLocalTime', () => {
  it('adds the allocated minutes to a local time', () => {
    expect(addMinutesToLocalTime('08:00:00', 120)).toBe('10:00');
    expect(addMinutesToLocalTime('08:15', 90)).toBe('09:45');
    expect(addMinutesToLocalTime('09:30:00', 45)).toBe('10:15');
  });

  it('wraps at midnight as a wall clock does', () => {
    expect(addMinutesToLocalTime('23:30:00', 60)).toBe('00:30');
  });

  it('passes through a value that is not a local time', () => {
    expect(addMinutesToLocalTime('לא שעה', 30)).toBe('לא שעה');
  });
});

/**
 * Every amount is grouped by thousands, on screen and in the field it is typed
 * into (owner instruction, 2026-09-24): 1,000 and not 1000. The commas a
 * person types are dropped again before the API sees the value.
 */
describe('amounts as typed', () => {
  it('starts a field grouped, with no currency sign', () => {
    expect(formatAmount('1000.00')).toBe('1,000.00');
    expect(formatAmount('40000')).toBe('40,000');
    expect(formatAmount('999.50')).toBe('999.50');
    expect(formatAmount(null)).toBe('');
    expect(formatAmount('')).toBe('');
  });

  it('takes back what a person types, commas, shekel sign and spaces included', () => {
    expect(normaliseAmount('2,400')).toBe('2400');
    expect(normaliseAmount(' ₪ 40,000.50 ')).toBe('40000.50');
    expect(normaliseAmount('1000')).toBe('1000');
    // Nothing else is repaired: the API decides whether what is left is money.
    expect(normaliseAmount('12a')).toBe('12a');
  });
});
