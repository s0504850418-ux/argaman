import type { IsoDate, MoneyString } from '@argaman/shared-types';

import { vatFor } from './finance.ts';
import { money } from './money.ts';
import { addDaysToIsoDate, addMonthsToIsoDate } from './time.ts';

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

/** The month before the one containing `date`. What a run on the 1st bills for. */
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
  } | null;
  source: { type: string; id: string; description?: string | null };
  amounts: ChargeAmounts;
  period?: BillingPeriod | null;
}

export function buildChargeSnapshot(input: ChargeSnapshotInput): Record<string, unknown> {
  return {
    plan: input.plan,
    source: {
      type: input.source.type,
      id: input.source.id,
      description: input.source.description ?? null,
    },
    amount: input.amounts.amount,
    vat_amount: input.amounts.vatAmount,
    billing_period:
      input.period == null ? null : { start: input.period.start, end: input.period.end },
  };
}
