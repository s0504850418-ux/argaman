import type { IsoDate, MoneyString } from '@argaman/shared-types';

import { vatFor } from './finance.ts';
import { money, multiplyByRatio, toMoneyString } from './money.ts';
import { addDaysToIsoDate, addMonthsToIsoDate, businessDate } from './time.ts';

/**
 * Billing periods and what a charge is worth.
 *
 * A plan is a monthly subscription, so the unit of billing is a calendar month
 * in the business timezone. Everything here is pure date and decimal
 * arithmetic — no clock, no database — because the billing run has to be
 * replayable: asked for the same month twice it must produce the same answer,
 * and Doc 2 section 11 requires a critical job to be safe to run twice.
 */

export interface BillingPeriod {
  /** First day of the month, inclusive. */
  start: IsoDate;
  /** Last day of the month, inclusive — matching the charges range constraint. */
  end: IsoDate;
}

/**
 * The calendar month containing a date.
 *
 * Inclusive at both ends, because `charges_billing_period_ordered` compares
 * `end >= start` and an exclusive end would read as the following month on
 * every invoice a person looks at.
 */
export function billingPeriodFor(date: IsoDate): BillingPeriod {
  const start = `${date.slice(0, 7)}-01` as IsoDate;
  return { start, end: addDaysToIsoDate(addMonthsToIsoDate(start, 1), -1) };
}

/**
 * The prorated FIRST period of a site's FIRST plan (owner approval,
 * 2026-10-01, finding 3ב): a plan that begins mid-month is billed from its
 * start day to the month's end, inclusive of the start day —
 * monthly price × days ÷ days-in-month, rounded to the agora by the same
 * half-away-from-zero rule every money ratio here uses, VAT on top by the
 * existing `chargeAmountsFor`. A plan that begins on the 1st is a full
 * month and never comes here.
 */
export interface ProratedFirstPeriod extends BillingPeriod {
  /** Days billed, the start day included. */
  days: number;
  daysInMonth: number;
}

export function proratedFirstPeriod(validFrom: IsoDate): ProratedFirstPeriod {
  const whole = billingPeriodFor(validFrom);
  const dayOfMonth = Number(validFrom.slice(8, 10));
  const daysInMonth = Number(whole.end.slice(8, 10));
  return {
    start: validFrom,
    end: whole.end,
    days: daysInMonth - dayOfMonth + 1,
    daysInMonth,
  };
}

export function prorateMonthlyPrice(monthlyPrice: string, validFrom: IsoDate): MoneyString {
  const period = proratedFirstPeriod(validFrom);
  return toMoneyString(
    multiplyByRatio(monthlyPrice, BigInt(period.days), BigInt(period.daysInMonth)),
  );
}

/**
 * The service month a run on `date` bills for. **Advance billing** — frozen
 * business decision.
 *
 * The recurring monthly subscription is billed for the service month at the
 * start of that month, so a run on the first of October produces October's
 * charges and not September's. The plan version used is the one in force on
 * the first day of that same month, which is what keeps a mid-month plan change
 * out of a charge already issued.
 *
 * The two consequences worth stating, because both are properties somebody
 * will rely on:
 *
 *   * **An issued charge is never rewritten.** `charges` is append-only and
 *     carries a unique index per source per period, so a rerun skips what it
 *     already billed rather than recomputing it. A correction is a credit note
 *     or a new charge, never an edit.
 *   * **A plan that changes on the 10th does not change that month's charge.**
 *     The thirty-day notice on a plan change means the office already chose
 *     the date the new terms begin; billing in advance simply means that date
 *     lands in a month whose invoice has not been issued yet.
 */
export function advanceBillingPeriodFor(date: IsoDate): BillingPeriod {
  return billingPeriodFor(date);
}

/**
 * The month before the one containing `date`.
 *
 * Kept because it is the arrears reading of the same calendar, and naming it
 * makes the frozen choice legible: the billing run does **not** call this.
 * Billing is in advance (`advanceBillingPeriodFor`). This exists so that
 * "which month does a run bill?" has a visible answer with both options on the
 * page rather than one buried default.
 */
export function previousBillingPeriod(date: IsoDate): BillingPeriod {
  return billingPeriodFor(addMonthsToIsoDate(`${date.slice(0, 7)}-01` as IsoDate, -1));
}

export interface ChargeAmounts {
  amount: MoneyString;
  vatAmount: MoneyString;
}

/**
 * Splits a gross-of-nothing price into the two columns a charge stores.
 *
 * VAT is stored separately rather than folded in, so an invoice can show the
 * split the way a customer expects to check it, and so a VAT rate change never
 * has to be reverse-engineered out of a total.
 */
export function chargeAmountsFor(netAmount: MoneyString | string): ChargeAmounts {
  return { amount: netAmount as MoneyString, vatAmount: vatFor(netAmount) };
}

/** Whether a price is worth issuing a charge for at all. */
export function isBillableAmount(netAmount: MoneyString | string): boolean {
  return money(netAmount).minorUnits > 0n;
}

/**
 * The next billing run that will invoice these plan versions (round 2d
 * part 3, item ג): the earliest first-of-month strictly after `today` on
 * which a version is in force whose monthly price the run bills — the same
 * two conditions `billPlans` applies per site, version-in-force and
 * `isBillableAmount`, so the fact a screen shows and the charge the run
 * issues cannot disagree. Null when no such run is in sight: no versions, a
 * frozen price of zero with nothing after it, a plan that ends first. The
 * caller answers for the site being active — an inactive site is billed
 * never, whatever its plan says.
 */
export function nextPlanBillingDate<T extends { monthly_price: MoneyString | string }>(
  versions: readonly T[],
  today: IsoDate,
  periodOf: (version: T) => { validFrom: IsoDate | string; validTo: IsoDate | string | null },
): IsoDate | null {
  const firstOfMonthAfter = (date: IsoDate | string): IsoDate =>
    addMonthsToIsoDate(`${date.slice(0, 7)}-01` as IsoDate, 1);

  // The only dates a run bills are firsts of months, and the only firsts
  // worth testing are the next one and the first each future version reaches.
  const candidates = new Set<IsoDate>([firstOfMonthAfter(today)]);
  for (const version of versions) {
    const from = periodOf(version).validFrom;
    if (from <= today) continue;
    candidates.add(from.endsWith('-01') ? (from as IsoDate) : firstOfMonthAfter(from));
  }

  for (const candidate of [...candidates].sort()) {
    const inForce = versions.find((version) => {
      const period = periodOf(version);
      return (
        period.validFrom <= candidate && (period.validTo === null || candidate < period.validTo)
      );
    });
    if (inForce !== undefined && isBillableAmount(inForce.monthly_price)) return candidate;
  }
  return null;
}

/**
 * What a charge freezes at the moment it is issued.
 *
 * Doc 2 section 8 is explicit about the contents: price, plan, discount, terms,
 * VAT and the source of the charge — all captured at charge time and never
 * re-derived. ERD.md section 8 says the same of `plan_snapshot`, which is why
 * this is built here rather than assembled ad hoc per charge type: a one-off
 * overage charge needs the same frozen context as a monthly one, or the
 * invoice it produces cannot be explained a year later.
 *
 * `plan` is null only when the site genuinely had no plan version in force on
 * the date — an SOS at a site between contracts, say. The absence is recorded
 * rather than hidden, because "there was no plan" is itself the explanation.
 */
export interface ChargeSnapshotInput {
  plan: {
    plan_type: string;
    visits_per_month: number;
    hours_per_visit: string;
    monthly_price: MoneyString;
    min_visits_guaranteed: number | null;
    valid_from: IsoDate;
    discount_notes: string | null;
    /** What an emergency call-out cost per hour under these terms. */
    sos_hourly_rate: MoneyString | null;
  } | null;
  source: {
    type: string;
    id: string;
    description?: string | null;
    /**
     * The SOS late-arrival flag, on an SOS charge only.
     *
     * STATE_MACHINES.md section 3 puts it "on the eventual charges record".
     * It is a flag and never an amount: the compensation itself is an
     * owner_admin judgement recorded as a credit note (ERD.md section 8), and
     * the flag is what tells them this charge is waiting on one.
     */
    compensation_due?: boolean;
    /**
     * What else explains this source's price, frozen with it: for an SOS call
     * the rate, where it came from (contract or plan), the contract terms
     * version, and who recorded the departure (DECISIONS.md sections 32, 39).
     */
    details?: Record<string, unknown>;
  };
  amounts: ChargeAmounts;
  /** The fully credited charge this one corrects (DECISIONS.md section 39). */
  replacesChargeId?: string | null;
  period?: BillingPeriod | null;
}

export function buildChargeSnapshot(input: ChargeSnapshotInput): Record<string, unknown> {
  return {
    plan: input.plan,
    source: {
      type: input.source.type,
      id: input.source.id,
      description: input.source.description ?? null,
      // Present only where the source can carry it, so a plan or overage
      // charge does not gain a field that means nothing for it.
      ...(input.source.compensation_due === undefined
        ? {}
        : { compensation_due: input.source.compensation_due }),
      ...(input.source.details === undefined ? {} : { details: input.source.details }),
    },
    ...(input.replacesChargeId == null ? {} : { replaces_charge_id: input.replacesChargeId }),
    amount: input.amounts.amount,
    vat_amount: input.amounts.vatAmount,
    billing_period:
      input.period == null ? null : { start: input.period.start, end: input.period.end },
  };
}

/**
 * Whether a run may bill a period at all.
 *
 * Billing is in advance, so the latest billable month is the one in progress
 * on the server clock, read in the business timezone. Anything later would
 * invoice a month whose plan version may still change under the thirty-day
 * notice, and the unique index per site per period would then refuse the
 * corrected charge as a duplicate. Earlier months stay billable: that is a
 * catch-up run, and it bills at the terms those months started on.
 */
export function isBillablePeriod(period: BillingPeriod, now: Date): boolean {
  return period.start <= advanceBillingPeriodFor(businessDate(now)).start;
}
