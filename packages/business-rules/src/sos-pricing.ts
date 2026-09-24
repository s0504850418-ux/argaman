import { API_ERROR_CODES, SOS_EXTRA_HOUR_RATE, SOS_INCLUDED_MINUTES } from '@argaman/shared-types';
import type { ApiErrorCode, MoneyString } from '@argaman/shared-types';

import { add, multiplyByRatio, toMoneyString } from './money.ts';

/**
 * What an emergency call-out costs — the owner's rule of 2026-09-24
 * (DECISIONS.md section 32, which expressly replaces section 1).
 *
 * **The package's SOS figure is a call-out fee, not an hourly rate.** It
 * covers the call-out and the first hour of work. Every hour beyond the first
 * is `SOS_EXTRA_HOUR_RATE` (300 ILS), the same on every package. On the 300
 * package: 20 minutes is 300, an hour is 300, two hours are 600.
 *
 * Time beyond the first hour is priced in proportion to the time actually
 * worked — ninety minutes on the 300 package is 300 + 150 = 450. The owner's
 * examples are whole hours; carrying the old "no rounding up" principle over
 * to the part-hour beyond the first is an interpretation, recorded in section
 * 32 and put to the owner as a question rather than decided quietly.
 *
 * Unchanged from before: the fee is read from the plan version in force when
 * the call-out was raised; a call-out with no recorded arrival is not priced
 * (nothing here invents an arrival or a working time); arithmetic is exact, in
 * minor units, with no float.
 */

/** Milliseconds in the hour the rate is quoted against. Not a policy knob. */
const MILLISECONDS_PER_HOUR = 3_600_000n;

export type SosPriceRefusal = 'no_billable_time' | 'no_rate_on_plan';

/**
 * The billable window of a call-out.
 *
 * Arrival to resolution, which is the time the technician actually spent on
 * site. Interpretation, and stated as one: the included hour and the hours
 * beyond it are hours of work, `sos_requests` records `technician_arrived_at` and `resolved_at`
 * and nothing else that could bound the work, and billing from `requested_at`
 * would charge the customer for the travel their three-hour arrival commitment
 * already covers.
 *
 * A call-out with no recorded arrival cannot be priced. That is a gap in what
 * was written down rather than a free call-out, so it is refused and reported.
 */
export function sosBillableDuration(input: {
  arrivedAt: Date | null;
  resolvedAt: Date | null;
}): number | null {
  if (input.arrivedAt === null || input.resolvedAt === null) return null;
  const milliseconds = input.resolvedAt.getTime() - input.arrivedAt.getTime();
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
   * The call-out fee of the package in force when the call-out was raised
   * (`site_plans.sos_hourly_rate` — the column kept its old name). It covers
   * the first hour.
   *
   * Null when that plan version carries none, which is not a free call-out: it
   * is a package whose SOS terms nobody has set, and the caller reports it
   * rather than choosing a figure.
   */
  callOutFee: MoneyString | string | null;
}

export type SosPriceResult =
  | {
      ok: true;
      amount: MoneyString;
      /** The exact time on site the price was computed from, in milliseconds. Never rounded. */
      durationMs: number;
      /** The package's call-out fee, for the charge snapshot. */
      callOutFee: MoneyString;
      /** Time beyond the included hour, in milliseconds (0 when none). */
      extraMs: number;
      /** What the time beyond the included hour cost. */
      extraAmount: MoneyString;
    }
  | { ok: false; reason: SosPriceRefusal; code: ApiErrorCode; message: string };

export function sosCallOutPrice(input: SosPriceInput): SosPriceResult {
  const { durationMs, callOutFee } = input;

  if (!Number.isFinite(durationMs) || durationMs < 0) {
    return {
      ok: false,
      reason: 'no_billable_time',
      code: API_ERROR_CODES.VALIDATION_FAILED,
      message: 'לא נרשם זמן עבודה לקריאת החירום.',
    };
  }

  if (callOutFee === null) {
    return {
      ok: false,
      reason: 'no_rate_on_plan',
      code: API_ERROR_CODES.NOT_CONFIGURED,
      message:
        'לא הוגדרו דמי קריאת חירום במסלול שהיה בתוקף באותו מועד. יש להשלים את תנאי המסלול לפני הפקת החיוב.',
    };
  }

  const included = SOS_INCLUDED_MINUTES * 60_000;
  const extraMs = Math.max(0, Math.trunc(durationMs) - included);
  // rate × milliseconds ÷ milliseconds-per-hour, in minor units, rounded half
  // away from zero at the last agora — the convention VAT already follows.
  const extraAmount = multiplyByRatio(SOS_EXTRA_HOUR_RATE, BigInt(extraMs), MILLISECONDS_PER_HOUR);
  const fee = multiplyByRatio(callOutFee, 1n, 1n);

  return {
    ok: true,
    amount: toMoneyString(add(fee, extraAmount)),
    durationMs,
    callOutFee: toMoneyString(fee),
    extraMs,
    extraAmount: toMoneyString(extraAmount),
  };
}
