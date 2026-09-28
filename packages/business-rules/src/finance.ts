import { SOS_LATE_ARRIVAL_COMPENSATION_FROM_HOUR, VAT_RATE } from '@argaman/shared-types';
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

/**
 * Which way a balance points, and by how much.
 *
 * `outstandingBalance` is signed: it goes below zero when the credits of a
 * site exceed its unpaid charges — a credit on a charge that was then paid in
 * full does it, and so does the 99,999 credit issued on Staging before
 * DECISIONS.md §31 capped them. A negative balance is money the customer holds
 * with Argaman, "יתרת זכות", never a debt: shown under "חובות פתוחים" with a
 * minus sign it reads as a debt to anyone glancing at it, and summed into the
 * debts it hides real debts behind a credit (release-gates round, 2026-09-27).
 * So every screen asks here: the direction, and the amount without its sign.
 */
export function balanceDirection(balance: MoneyString | string): {
  inCredit: boolean;
  /** The magnitude, never negative. */
  amount: MoneyString;
} {
  const value = money(balance);
  const inCredit = value.minorUnits < 0n;
  return {
    inCredit,
    amount: toMoneyString({ minorUnits: inCredit ? -value.minorUnits : value.minorUnits }),
  };
}

/**
 * Balances of many sites, the debts and the credits apart.
 *
 * `owedTotal` is the sum of the balances above zero only — what customers owe —
 * so a credit at one site never reduces the debt shown for the others.
 * `creditTotal` is the sum of the credits, as a positive amount, shown
 * separately. The signed net of the two is what ERD.md §8's formula gives
 * summed across the sites, and stays with the callers that already report it.
 */
export function splitBalances(balances: readonly (MoneyString | string)[]): {
  owedTotal: MoneyString;
  owedCount: number;
  creditTotal: MoneyString;
  creditCount: number;
} {
  const owed: MoneyString[] = [];
  const credit: MoneyString[] = [];
  for (const balance of balances) {
    const direction = balanceDirection(balance);
    if (direction.inCredit) credit.push(direction.amount);
    else if (money(direction.amount).minorUnits > 0n) owed.push(direction.amount);
  }
  return {
    owedTotal: toMoneyString(sum(owed)),
    owedCount: owed.length,
    creditTotal: toMoneyString(sum(credit)),
    creditCount: credit.length,
  };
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
  /**
   * The call's commitment start (`sosCommitmentStart`, DECISIONS.md section
   * 38) — the clock the SLA runs on. A call opened at night at a site with no
   * night coverage is not "late" for the hours before its window opened.
   */
  commitmentStartsAt: Date;
  technicianArrivedAt: Date | null;
  now: Date;
}): boolean {
  const arrival = input.technicianArrivedAt ?? input.now;
  const elapsedHours = (arrival.getTime() - input.commitmentStartsAt.getTime()) / 3_600_000;
  return elapsedHours >= SOS_LATE_ARRIVAL_COMPENSATION_FROM_HOUR;
}
