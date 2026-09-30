import { describe, expect, it } from 'vitest';

import type { ChargeSummary } from '@argaman/api-client';

import {
  chargePeriod,
  hoursToMinutes,
  isChargeOverdue,
  isInCredit,
  unpaidCount,
  weekdayName,
} from '@argaman/client-core';

/**
 * Money and dates on a customer's phone.
 *
 * Two failures are being prevented here, and both have been seen in the wild.
 * A business date parsed as a `Date` shows the previous month to anyone east of
 * Greenwich, which is everyone using this system. And a decimal string turned
 * into a number to be added up produces a balance that disagrees with the
 * invoice the customer is holding.
 */

function charge(overrides: Partial<ChargeSummary> = {}): ChargeSummary {
  return {
    id: 'charge-1',
    site_id: 'site-1',
    charge_type: 'plan_monthly',
    source_id: 'plan-1',
    amount: '1000.00',
    vat_amount: '180.00',
    total: '1180.00',
    plan_snapshot: null,
    description: null,
    billing_period_start: null,
    billing_period_end: null,
    status: 'unpaid',
    payment_method: null,
    paid_at: null,
    created_at: '2026-03-01T08:00:00.000Z',
    ...overrides,
  };
}

describe('counting what is still owed', () => {
  it('counts only the unpaid rows on the page', () => {
    const items = [charge(), charge({ id: 'b', status: 'paid' }), charge({ id: 'c' })];
    expect(unpaidCount(items)).toBe(2);
  });

  it('counts nothing on an empty page rather than throwing', () => {
    expect(unpaidCount([])).toBe(0);
  });
});

/**
 * "באיחור" (round 2d part 3, item ד): unpaid past its due date. The staff
 * screens tag it; the portal shows the date and never the tag — the rule
 * lives here so the tag reads the same on both staff surfaces.
 */
describe('a charge past its due date', () => {
  it('is late only while unpaid and only past the date', () => {
    const late = charge({ due_date: '2026-03-31' });
    expect(isChargeOverdue(late, '2026-04-01')).toBe(true);
    // On the due day itself the customer still has the day.
    expect(isChargeOverdue(late, '2026-03-31')).toBe(false);
    expect(isChargeOverdue(charge({ due_date: '2026-03-31', status: 'paid' }), '2026-04-01')).toBe(
      false,
    );
  });

  it('never calls a payload from before the field late', () => {
    expect(isChargeOverdue(charge(), '2026-04-01')).toBe(false);
  });
});

describe('a balance that has gone the other way', () => {
  it('recognises a credit', () => {
    // Credit notes exceeding what is unpaid — after a late emergency arrival,
    // for instance. Showing this as an amount due would tell a customer to pay
    // money they do not owe.
    expect(isInCredit('-250.00')).toBe(true);
  });

  it('treats nothing owed as not a credit', () => {
    expect(isInCredit('0.00')).toBe(false);
    expect(isInCredit('1180.00')).toBe(false);
  });
});

describe('the period a plan charge covers', () => {
  it('names a whole month in words', () => {
    const period = chargePeriod(
      charge({ billing_period_start: '2026-03-01', billing_period_end: '2026-03-31' }),
    );

    // March, not February: the date is split rather than handed to `new Date`,
    // which would attach midnight UTC to a date that has no time at all.
    expect(period).toBe('מרץ 2026');
  });

  it('shows a range when the period crosses a month', () => {
    expect(
      chargePeriod(
        charge({ billing_period_start: '2026-03-15', billing_period_end: '2026-04-14' }),
      ),
    ).toBe('15/03/2026 – 14/04/2026');
  });

  it('has no period for a charge that is a single event', () => {
    // An overage, an emergency or quoted work happened once; the screen shows
    // its description instead of an empty field.
    expect(chargePeriod(charge({ charge_type: 'overage' }))).toBeNull();
  });

  it('refuses to invent a period from a malformed date', () => {
    expect(
      chargePeriod(charge({ billing_period_start: 'March', billing_period_end: '2026-03-31' })),
    ).toBeNull();
  });
});

describe('how long a visit lasts, from a decimal string', () => {
  it('converts half an hour exactly', () => {
    expect(hoursToMinutes('1.50')).toBe(90);
    expect(hoursToMinutes('0.50')).toBe(30);
  });

  it('handles whole hours written with and without decimals', () => {
    expect(hoursToMinutes('2')).toBe(120);
    expect(hoursToMinutes('2.00')).toBe(120);
  });

  it('reads one decimal place the same as two', () => {
    expect(hoursToMinutes('1.5')).toBe(hoursToMinutes('1.50'));
  });

  it('rounds a third of an hour to the nearest minute', () => {
    expect(hoursToMinutes('0.33')).toBe(20);
  });

  it('returns null rather than a wrong number for something that is not a decimal', () => {
    expect(hoursToMinutes('שעתיים')).toBeNull();
    expect(hoursToMinutes('')).toBeNull();
  });
});

describe('the day a recurring visit falls on', () => {
  it('counts from Sunday, as the column does', () => {
    expect(weekdayName(0)).toBe('ראשון');
    expect(weekdayName(4)).toBe('חמישי');
  });

  it('returns nothing for a day that does not exist', () => {
    expect(weekdayName(9)).toBe('');
  });
});
