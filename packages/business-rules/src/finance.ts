import {
  SOS_ARRIVAL_SLA_HOURS,
  SOS_LATE_ARRIVAL_COMPENSATION_FROM_HOUR,
  VAT_RATE,
} from '@argaman/shared-types';
import type { MoneyString } from '@argaman/shared-types';

import { add, money, multiplyByRatio, subtract, sum, toMoneyString } from './money.ts';

/**
 * Financial invariants.
 *
 * Everything here is arithmetic on decimal strings; no value passes through a
 * float on the way. The rules themselves are short, but they are the ones a
 * customer will check by hand, so they get their own tests rather than living
 * inline in a handler.
 */

const VAT_NUMERATOR = BigInt(Math.round(VAT_RATE * 10_000));
const VAT_DENOMINATOR = 10_000n;

export function vatFor(netAmount: MoneyString | string): MoneyString {
  return toMoneyString(multiplyByRatio(netAmount, VAT_NUMERATOR, VAT_DENOMINATOR));
}

export function grossTotal(netAmount: MoneyString | string): MoneyString {
  return toMoneyString(add(netAmount, vatFor(netAmount)));
}

export interface ChargeLike {
  amount: MoneyString | string;
  vatAmount: MoneyString | string;
  status: 'unpaid' | 'paid';
}

export interface CreditNoteLike {
  amount: MoneyString | string;
}

/**
 * What a site currently owes.
 *
 * ERD.md section 8 is explicit that this is computed at the reporting layer
 * rather than stored: unpaid charges including VAT, less credits. Storing it
 * would mean two sources of truth for the same number, and the stored one
 * would eventually be the wrong one.
 *
 * Credits are held as positive magnitudes and always subtracted, which is what
 * keeps every money column in the schema non-negative.
 */
export function outstandingBalance(input: {
  charges: readonly ChargeLike[];
  creditNotes: readonly CreditNoteLike[];
}): MoneyString {
  const unpaid = input.charges
    .filter((charge) => charge.status === 'unpaid')
    .map((charge) => add(charge.amount, charge.vatAmount));

  const credits = sum(input.creditNotes.map((note) => note.amount));
  return toMoneyString(subtract(sum(unpaid), credits));
}

/** The amount a payment has to match exactly; there are no partial payments. */
export function settlementAmount(charge: ChargeLike): MoneyString {
  return toMoneyString(add(charge.amount, charge.vatAmount));
}

export function isFullSettlement(charge: ChargeLike, paymentAmount: MoneyString | string): boolean {
  return money(settlementAmount(charge)).minorUnits === money(paymentAmount).minorUnits;
}

/**
 * The credit ceiling (DECISIONS.md section 31, 2026-09-24).
 *
 * A credit may not be larger than the charge it corrects. "The charge" is its
 * total with VAT — what the customer owes, and what a credit is subtracted
 * from in the open balance — less every credit already issued against it.
 * Beyond that only the owner approves, as an explicit act rather than a typo.
 */
export function creditCeiling(input: {
  charge: ChargeLike;
  alreadyCredited: readonly (MoneyString | string)[];
  proposed: MoneyString | string;
}): { exceeds: boolean; remaining: MoneyString; chargeTotal: MoneyString } {
  const chargeTotal = settlementAmount(input.charge);
  const remaining = subtract(chargeTotal, sum(input.alreadyCredited));
  return {
    exceeds: money(input.proposed).minorUnits > remaining.minorUnits,
    remaining: toMoneyString(remaining),
    chargeTotal,
  };
}

/**
 * Whether a late SOS arrival earns the customer compensation.
 *
 * The SLA is three hours. From the fourth hour onward the eventual charge is
 * flagged, and owner_admin decides the amount per incident and records it as a
 * credit note. The amount is deliberately not computed here: it is an
 * operational judgement, not a stored parameter, and pretending otherwise
 * would put a number in front of a customer that nobody chose.
 */
export function isCompensationDue(input: {
  requestedAt: Date;
  technicianArrivedAt: Date | null;
  now: Date;
}): boolean {
  const arrival = input.technicianArrivedAt ?? input.now;
  const elapsedHours = (arrival.getTime() - input.requestedAt.getTime()) / 3_600_000;
  return elapsedHours >= SOS_LATE_ARRIVAL_COMPENSATION_FROM_HOUR;
}

export function sosArrivalTarget(requestedAt: Date): Date {
  return new Date(requestedAt.getTime() + SOS_ARRIVAL_SLA_HOURS * 3_600_000);
}

export function isPastArrivalSla(input: { requestedAt: Date; now: Date }): boolean {
  return input.now.getTime() > sosArrivalTarget(input.requestedAt).getTime();
}
