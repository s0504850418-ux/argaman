import { describe, expect, it } from 'vitest';

import { asBranded } from '@argaman/shared-types';
import type { IsoDate, MoneyString } from '@argaman/shared-types';

import {
  billingPeriodFor,
  buildChargeSnapshot,
  chargeAmountsFor,
  isBillableAmount,
  isBillablePeriod,
  nextPlanBillingDate,
  previousBillingPeriod,
  prorateMonthlyPrice,
  proratedFirstPeriod,
} from './billing.ts';
import { add, toMoneyString } from './money.ts';

const date = (value: string): IsoDate => asBranded<IsoDate>(value);
const price = (value: string): MoneyString => asBranded<MoneyString>(value);

/**
 * The billing run is replayable, so its arithmetic has to be too: asked for
 * the same month twice it must produce the same period, the same figures and
 * the same snapshot, whatever day it happens to run on.
 */

/**
 * Round 2d part 3, item ג: the date a screen shows must be a date the run
 * will actually bill — same version-in-force rule, same billable-amount rule.
 */
describe('nextPlanBillingDate', () => {
  interface Version {
    monthly_price: string;
    valid_from: string;
    valid_to: string | null;
  }
  const periodOf = (version: Version) => ({
    validFrom: version.valid_from,
    validTo: version.valid_to,
  });
  const next = (versions: Version[], today: string) =>
    nextPlanBillingDate(versions, date(today), periodOf);

  it('is the first of next month while a priced version holds', () => {
    const versions = [{ monthly_price: '2400.00', valid_from: '2026-01-01', valid_to: null }];
    expect(next(versions, '2026-03-10')).toBe('2026-04-01');
    // On the first itself, the next run is a month away — billing already ran.
    expect(next(versions, '2026-04-01')).toBe('2026-05-01');
  });

  it('is null for a price of zero, and null with no versions at all', () => {
    expect(
      next([{ monthly_price: '0.00', valid_from: '2026-01-01', valid_to: null }], '2026-03-10'),
    ).toBeNull();
    expect(next([], '2026-03-10')).toBeNull();
  });

  it('skips to the month a future priced version reaches', () => {
    // Frozen at zero now; real terms from mid-April. April's first has the
    // zero version in force, so the first billable run is May's.
    expect(
      next(
        [
          { monthly_price: '0.00', valid_from: '2026-01-01', valid_to: '2026-04-15' },
          { monthly_price: '1800.00', valid_from: '2026-04-15', valid_to: null },
        ],
        '2026-03-10',
      ),
    ).toBe('2026-05-01');
    // A future version starting exactly on a first is billed that very month.
    expect(
      next([{ monthly_price: '1800.00', valid_from: '2026-06-01', valid_to: null }], '2026-03-10'),
    ).toBe('2026-06-01');
  });

  it('is null when the only version ends before the next first', () => {
    expect(
      next(
        [{ monthly_price: '2400.00', valid_from: '2026-01-01', valid_to: '2026-03-20' }],
        '2026-03-10',
      ),
    ).toBeNull();
  });
});

describe('billingPeriodFor', () => {
  it('is the calendar month containing the date, inclusive at both ends', () => {
    expect(billingPeriodFor(date('2026-03-17'))).toEqual({
      start: '2026-03-01',
      end: '2026-03-31',
    });
  });

  it('handles a short month', () => {
    expect(billingPeriodFor(date('2026-02-10')).end).toBe('2026-02-28');
  });

  it('handles a leap February', () => {
    expect(billingPeriodFor(date('2028-02-10')).end).toBe('2028-02-29');
  });

  it('handles December without rolling the year wrong', () => {
    expect(billingPeriodFor(date('2026-12-31'))).toEqual({
      start: '2026-12-01',
      end: '2026-12-31',
    });
  });

  it('gives the same period for any day in the month, which is what makes a rerun safe', () => {
    const first = billingPeriodFor(date('2026-05-01'));
    const last = billingPeriodFor(date('2026-05-31'));
    expect(first).toEqual(last);
  });
});

describe('previousBillingPeriod', () => {
  it('is the month before, which is what a run on the first bills for', () => {
    expect(previousBillingPeriod(date('2026-03-01'))).toEqual({
      start: '2026-02-01',
      end: '2026-02-28',
    });
  });

  it('crosses the year boundary backwards', () => {
    expect(previousBillingPeriod(date('2026-01-15'))).toEqual({
      start: '2025-12-01',
      end: '2025-12-31',
    });
  });
});

describe('chargeAmountsFor', () => {
  it('keeps VAT in its own column rather than folding it into the price', () => {
    // 18% of 2400 is 432 exactly.
    expect(chargeAmountsFor(price('2400.00'))).toEqual({
      amount: '2400.00',
      vatAmount: '432.00',
    });
  });

  it('rounds VAT to the agora, half away from zero', () => {
    // 18% of 175.55 is 31.599, which rounds to 31.60.
    expect(chargeAmountsFor(price('175.55')).vatAmount).toBe('31.60');
  });

  it('never puts a price through a float', () => {
    // 0.1 + 0.2 arithmetic would surface here as 0.30000000000000004 * 0.18.
    expect(chargeAmountsFor(price('0.30')).vatAmount).toBe('0.05');
  });
});

describe('isBillableAmount', () => {
  it('refuses to raise a charge for nothing', () => {
    expect(isBillableAmount(price('0.00'))).toBe(false);
    expect(isBillableAmount(price('0.01'))).toBe(true);
  });
});

describe('buildChargeSnapshot', () => {
  const plan = {
    plan_type: 'standard',
    visits_per_month: 4,
    hours_per_visit: '3.00',
    monthly_price: price('2400.00'),
    min_visits_guaranteed: null,
    valid_from: date('2026-01-01'),
    discount_notes: null,
    sos_hourly_rate: null,
  };

  it('freezes price, plan, VAT and the source together', () => {
    const snapshot = buildChargeSnapshot({
      plan,
      source: { type: 'site_plan', id: 'plan-1' },
      amounts: chargeAmountsFor(price('2400.00')),
      period: billingPeriodFor(date('2026-03-05')),
    });

    // Doc 2 section 8: price, plan, discount, terms, VAT and the source of the
    // charge, all captured at charge time.
    expect(snapshot).toMatchObject({
      plan: { monthly_price: '2400.00', valid_from: '2026-01-01' },
      source: { type: 'site_plan', id: 'plan-1' },
      amount: '2400.00',
      vat_amount: '432.00',
      billing_period: { start: '2026-03-01', end: '2026-03-31' },
    });
  });

  it('carries the SOS late-arrival flag only where the source has one', () => {
    const sos = buildChargeSnapshot({
      plan,
      source: { type: 'sos', id: 'sos-1', compensation_due: true },
      amounts: chargeAmountsFor(price('500.00')),
    });
    const monthly = buildChargeSnapshot({
      plan,
      source: { type: 'site_plan', id: 'plan-1' },
      amounts: chargeAmountsFor(price('2400.00')),
    });

    // A flag, never an amount: the charge is still the full price, and what
    // the late arrival is worth is decided per incident as a credit note.
    expect(sos['source']).toMatchObject({ compensation_due: true });
    expect(sos['amount']).toBe('500.00');
    expect(monthly['source']).not.toHaveProperty('compensation_due');
  });

  it('records the absence of a plan rather than hiding it', () => {
    const snapshot = buildChargeSnapshot({
      plan: null,
      source: { type: 'time_overage', id: 'ov-1', description: 'תנור' },
      amounts: chargeAmountsFor(price('300.00')),
    });

    // A site between contracts still gets an explicable invoice: "there was no
    // plan" is the explanation, not a gap.
    expect(snapshot['plan']).toBeNull();
    expect(snapshot['billing_period']).toBeNull();
    expect(snapshot['source']).toEqual({
      type: 'time_overage',
      id: 'ov-1',
      description: 'תנור',
    });
  });
});

describe('isBillablePeriod', () => {
  // A run on 10 March, in the business timezone.
  const now = new Date('2026-03-10T08:00:00.000Z');

  it('allows the month in progress, which is what billing in advance means', () => {
    expect(isBillablePeriod(billingPeriodFor(date('2026-03-01')), now)).toBe(true);
  });

  it('allows an earlier month, which is a catch-up run', () => {
    expect(isBillablePeriod(billingPeriodFor(date('2026-01-01')), now)).toBe(true);
  });

  it('refuses a month that has not started', () => {
    // April's plan version may still change under the thirty-day notice, and
    // an April charge issued in March would block the corrected one.
    expect(isBillablePeriod(billingPeriodFor(date('2026-04-01')), now)).toBe(false);
  });

  it('decides the month in the business timezone, not UTC', () => {
    // 21:30 UTC on 31 March is already 1 April in Jerusalem, so April is the
    // month in progress and may be billed.
    const lateEvening = new Date('2026-03-31T21:30:00.000Z');
    expect(isBillablePeriod(billingPeriodFor(date('2026-04-01')), lateEvening)).toBe(true);
  });
});

/**
 * The prorated first month of a site's first plan (owner approval 2026-10-01,
 * finding 3ב): monthly price × days from the start day to the month's end,
 * the start day included, over the days of that month, rounded to the agora
 * half away from zero, VAT on top by the same `chargeAmountsFor` every
 * charge uses. The owner's own worked example is pinned first.
 */
describe('proratedFirstPeriod and prorateMonthlyPrice', () => {
  it('bills a plan from 16/10 at 1,000 as 516.13, VAT 92.90, total 609.03', () => {
    expect(proratedFirstPeriod(date('2026-10-16'))).toEqual({
      start: '2026-10-16',
      end: '2026-10-31',
      days: 16,
      daysInMonth: 31,
    });
    const net = prorateMonthlyPrice(price('1000.00'), date('2026-10-16'));
    expect(net).toBe('516.13');
    const amounts = chargeAmountsFor(net);
    expect(amounts).toEqual({ amount: '516.13', vatAmount: '92.90' });
    expect(toMoneyString(add(amounts.amount, amounts.vatAmount))).toBe('609.03');
  });

  it('counts February by its own year', () => {
    expect(proratedFirstPeriod(date('2026-02-16'))).toMatchObject({ days: 13, daysInMonth: 28 });
    expect(prorateMonthlyPrice(price('1000.00'), date('2026-02-16'))).toBe('464.29');
    expect(proratedFirstPeriod(date('2028-02-16'))).toMatchObject({ days: 14, daysInMonth: 29 });
    expect(prorateMonthlyPrice(price('1000.00'), date('2028-02-16'))).toBe('482.76');
  });

  it('a thirty-day month splits exactly', () => {
    expect(proratedFirstPeriod(date('2026-09-16'))).toMatchObject({ days: 15, daysInMonth: 30 });
    expect(prorateMonthlyPrice(price('1000.00'), date('2026-09-16'))).toBe('500.00');
  });

  it('from the first it is simply the whole month', () => {
    expect(proratedFirstPeriod(date('2026-10-01'))).toMatchObject({ days: 31, daysInMonth: 31 });
    expect(prorateMonthlyPrice(price('2400.00'), date('2026-10-01'))).toBe('2400.00');
  });

  it('the last day of the month is one day, rounded to the agora', () => {
    expect(proratedFirstPeriod(date('2026-10-31'))).toMatchObject({ days: 1, daysInMonth: 31 });
    expect(prorateMonthlyPrice(price('1000.00'), date('2026-10-31'))).toBe('32.26');
  });
});
