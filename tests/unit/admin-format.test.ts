import { describe, expect, it } from 'vitest';

import {
  formatAmount,
  formatDate,
  formatDateLong,
  formatInstant,
  formatMinutes,
  formatMoney,
  formatMonth,
  formatTime,
  orDash,
} from '../../apps/admin-web/src/lib/format.ts';
import { normaliseAmount } from '../../apps/admin-web/src/lib/forms.ts';

/**
 * How the Admin interface renders a value.
 *
 * Three of these carry a real risk and are the reason the file exists at all:
 * a business date must never be parsed as an instant, an instant must be read
 * in Jerusalem rather than in whatever timezone the server happens to run in,
 * and money must never pass through a number on its way to a screen.
 */

describe('business dates', () => {
  it('shows a date as the day it is, whatever the machine timezone', () => {
    // Parsed as an instant this would be midnight UTC and would render as the
    // last day of February to anybody east of Greenwich, which is everybody.
    expect(formatDate('2026-03-01')).toBe('01/03/2026');
  });

  it('names the weekday', () => {
    expect(formatDateLong('2026-03-01')).toBe('יום ראשון, 01/03/2026');
  });

  it('names the month, for the home screen\'s "this month" row', () => {
    expect(formatMonth('2026-09-23')).toBe('ספטמבר 2026');
    expect(formatMonth('2026-01-01')).toBe('ינואר 2026');
    expect(formatMonth('2026-13-01')).toBe('2026-13-01');
    expect(formatMonth(null)).toBe('—');
  });

  it('leaves anything that is not a date alone', () => {
    expect(formatDate('not-a-date')).toBe('not-a-date');
  });

  it('shows an em dash for nothing at all', () => {
    expect(formatDate(null)).toBe('—');
    expect(formatDate('')).toBe('—');
  });
});

describe('instants', () => {
  it('reads a UTC instant as the wall clock in Jerusalem', () => {
    // 12:00Z in March is 14:00 in Jerusalem.
    expect(formatInstant('2026-03-15T12:00:00.000Z')).toBe('15/03/2026 14:00');
  });

  it('crosses the day boundary the way the office experiences it', () => {
    // Ten at night UTC on the fifth is half past midnight on the sixth here.
    expect(formatInstant('2026-03-05T22:30:00.000Z')).toBe('06/03/2026 00:30');
  });

  it('refuses to render nonsense as a time', () => {
    expect(formatInstant('not-an-instant')).toBe('—');
  });
});

describe('times', () => {
  it('drops the seconds a time column carries', () => {
    expect(formatTime('09:00:00')).toBe('09:00');
  });
});

describe('money', () => {
  it('groups thousands without going through a number', () => {
    expect(formatMoney('1234.50')).toBe('₪1,234.50');
    expect(formatMoney('999.99')).toBe('₪999.99');
    expect(formatMoney('1000000.00')).toBe('₪1,000,000.00');
  });

  it('keeps every digit the server sent', () => {
    // The point of the whole decimal-string discipline: this value is not
    // representable in binary floating point and must survive untouched.
    expect(formatMoney('0.10')).toBe('₪0.10');
    expect(formatMoney('12345678901234.56')).toBe('₪12,345,678,901,234.56');
  });

  it('shows a credit balance as negative', () => {
    expect(formatMoney('-250.00')).toBe('₪-250.00');
  });

  it('handles a whole number with no decimal part', () => {
    expect(formatMoney('4200')).toBe('₪4,200');
  });

  it('leaves a value that is not money alone rather than mangling it', () => {
    expect(formatMoney('לא ידוע')).toBe('לא ידוע');
    expect(formatMoney(null)).toBe('—');
  });
});

describe('durations', () => {
  it('reads a duration the way a person says it', () => {
    expect(formatMinutes(45)).toBe('45 דקות');
    expect(formatMinutes(60)).toBe('שעה');
    expect(formatMinutes(90)).toBe('שעה וחצי');
    expect(formatMinutes(180)).toBe('3 שעות');
    expect(formatMinutes(200)).toBe('3 שעות ו-20 דקות');
  });
});

describe('empty values', () => {
  it('never leaves a cell looking broken', () => {
    expect(orDash(null)).toBe('—');
    expect(orDash('')).toBe('—');
    expect(orDash(0)).toBe('0');
    expect(orDash('ערך')).toBe('ערך');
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
