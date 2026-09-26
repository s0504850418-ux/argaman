import { API_ERROR_CODES, SOS_INCLUDED_MINUTES } from '@argaman/shared-types';
import type { ApiErrorCode, MoneyString } from '@argaman/shared-types';

import { add, multiplyByRatio, toMoneyString } from './money.ts';

/**
 * What an emergency call costs — DECISIONS.md section 32 as amended by the
 * owner on 2026-09-27.
 *
 * **One rate for the whole call.** The site's SOS rate is the call-out fee,
 * which includes the first hour of work, **and** the rate of every hour beyond
 * it, in proportion to the time worked, to the second. No rounding to the hour:
 * half an hour beyond the first is half the rate. On a 300 rate: 30 minutes is
 * 300, 80 minutes is 400, two hours are 600.
 *
 * The rule of 2026-09-24 put a fixed 300 on every hour after the first, on
 * every package. The owner removed it: the price list gives a more expensive
 * plan a cheaper emergency call (400 on the cheapest, 200 on the premium), and
 * a fixed second rate made the premium customer pay more than their rate on a
 * long call. "If a rate is below cost, it is corrected in the price list. A
 * second rate is not pasted on to correct the first."
 *
 * **Which rate** — `sosRateFor`: the site's contract terms in force when the
 * call was opened, and only when they set none, the plan version in force then.
 *
 * **Which time** — `sosBillableDuration`: arrival to departure. Closing the call
 * is an administrative act and is not billed (DECISIONS.md section 39).
 *
 * Unchanged: a call with no recorded arrival is not priced; nothing here
 * invents an arrival, a working time or a price; arithmetic is exact, in minor
 * units, with no float.
 */

/** Milliseconds in the hour the rate is quoted against. Not a policy knob. */
const MILLISECONDS_PER_HOUR = 3_600_000n;

export type SosRateSource = 'contract' | 'plan';

export interface SosRate {
  rate: MoneyString;
  /** Where it came from — printed on the charge, so nobody has to guess. */
  source: SosRateSource;
}

/**
 * The order the owner decided (DECISIONS.md section 32): the agreed rate in
 * the site's contract terms, and only if they set none, the plan's rate. An
 * empty agreed rate means "the price list", never zero.
 */
export function sosRateFor(input: {
  contractRate: MoneyString | string | null;
  planRate: MoneyString | string | null;
}): SosRate | null {
  if (input.contractRate !== null) {
    return { rate: toMoneyString(multiplyByRatio(input.contractRate, 1n, 1n)), source: 'contract' };
  }
  if (input.planRate !== null) {
    return { rate: toMoneyString(multiplyByRatio(input.planRate, 1n, 1n)), source: 'plan' };
  }
  return null;
}

export type SosPriceRefusal = 'no_billable_time' | 'no_rate';

/**
 * The billable window of a call: arrival to departure.
 *
 * Null when either end is missing. A missing arrival is a gap in what was
 * written down, reported rather than priced. A missing departure on a closed
 * call is not billed on its own: it waits for a management decision
 * (DECISIONS.md section 39), which records the departure that is billed.
 */
export function sosBillableDuration(input: {
  arrivedAt: Date | null;
  departedAt: Date | null;
}): number | null {
  if (input.arrivedAt === null || input.departedAt === null) return null;
  const milliseconds = input.departedAt.getTime() - input.arrivedAt.getTime();
  if (milliseconds < 0) return null;
  return milliseconds;
}

/**
 * A duration as a person reads it on a charge: "90 דקות", or "90 דקות ו־40
 * שניות". For the description only; the price is computed from the exact
 * milliseconds, not from this.
 */
export function describeSosDuration(durationMs: number): string {
  const totalSeconds = Math.floor(durationMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const minutePart = minutes === 1 ? 'דקה אחת' : `${String(minutes)} דקות`;
  if (seconds === 0) return minutePart;
  const secondPart = seconds === 1 ? 'שנייה אחת' : `${String(seconds)} שניות`;
  return minutes === 0 ? secondPart : `${minutePart} ו־${secondPart}`;
}

export interface SosPriceInput {
  /** Exact time on site in milliseconds, from `sosBillableDuration`. */
  durationMs: number;
  /**
   * The call's rate, from `sosRateFor`. Null when neither the contract nor the
   * plan in force when the call was opened sets one: not a free call, but
   * terms nobody has set, which the caller reports rather than choosing a
   * figure.
   */
  rate: MoneyString | string | null;
}

export type SosPriceResult =
  | {
      ok: true;
      amount: MoneyString;
      /** The exact time on site the price was computed from, in milliseconds. Never rounded. */
      durationMs: number;
      /** The rate, which is also the call-out fee covering the first hour. */
      rate: MoneyString;
      /** Time beyond the included hour, in milliseconds (0 when none). */
      extraMs: number;
      /** What the time beyond the included hour cost, at the same rate. */
      extraAmount: MoneyString;
    }
  | { ok: false; reason: SosPriceRefusal; code: ApiErrorCode; message: string };

export function sosCallOutPrice(input: SosPriceInput): SosPriceResult {
  const { durationMs, rate } = input;

  if (!Number.isFinite(durationMs) || durationMs < 0) {
    return {
      ok: false,
      reason: 'no_billable_time',
      code: API_ERROR_CODES.VALIDATION_FAILED,
      message: 'לא נרשם זמן עבודה לקריאת החירום.',
    };
  }

  if (rate === null) {
    return {
      ok: false,
      reason: 'no_rate',
      code: API_ERROR_CODES.NOT_CONFIGURED,
      message:
        'לא הוגדר תעריף קריאת חירום — לא בתנאי החוזה של הסניף ולא במסלול שהיה בתוקף בעת פתיחת הקריאה. יש להשלים את התעריף לפני הפקת החיוב.',
    };
  }

  const included = SOS_INCLUDED_MINUTES * 60_000;
  const extraMs = Math.max(0, Math.trunc(durationMs) - included);
  // The same rate for the time beyond the included hour: rate × milliseconds
  // ÷ milliseconds-per-hour, in minor units, rounded half away from zero at the
  // last agora — the convention VAT already follows.
  const extraAmount = multiplyByRatio(rate, BigInt(extraMs), MILLISECONDS_PER_HOUR);
  const fee = multiplyByRatio(rate, 1n, 1n);

  return {
    ok: true,
    amount: toMoneyString(add(fee, extraAmount)),
    durationMs,
    rate: toMoneyString(fee),
    extraMs,
    extraAmount: toMoneyString(extraAmount),
  };
}
