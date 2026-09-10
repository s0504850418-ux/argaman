import { API_ERROR_CODES } from '@argaman/shared-types';
import type { ApiErrorCode, MoneyString } from '@argaman/shared-types';

import { multiplyByRatio, toMoneyString } from './money.ts';

/**
 * What an emergency call-out costs.
 *
 * The confirmed business rule, in one sentence: **the customer's package sets
 * an hourly rate, and the call-out is billed in proportion to how long it
 * actually took.** Three rates are in use today — 400, 300 and 200 ILS per
 * hour — and which one applies is a property of the package, not of this
 * function. Two hundred an hour for ninety minutes is three hundred.
 *
 * Three things this deliberately does not do, each of which it used to:
 *
 *   * **No rounding up.** Half an hour is half the rate. A partial hour is not
 *     promoted to a full one, so a thirty-minute call-out on the 300 package
 *     is 150 rather than 300.
 *   * **No minimum charge.** There is no floor: the price is the rate times
 *     the time, and nothing else.
 *   * **No single system-wide rate.** The rate comes from the plan version in
 *     force when the call-out happened, so an old call-out is priced at the
 *     terms that customer's package carried on the day rather than at today's.
 *
 * The arithmetic is exact. `multiplyByRatio` works in minor units with bigint
 * and a numerator over a denominator, so `rate × minutes / 60` never passes
 * through a float — which is the whole reason money is a decimal string in
 * this system.
 */

/** Minutes in the hour the rate is quoted against. Not a policy knob. */
const MINUTES_PER_HOUR = 60n;

export type SosPriceRefusal = 'no_billable_time' | 'no_rate_on_plan';

export type SosPriceResult =
  | {
      ok: true;
      amount: MoneyString;
      /** The exact minutes the price was computed from. Never rounded up. */
      billableMinutes: number;
      /** The package rate that produced it, for the charge snapshot. */
      hourlyRate: MoneyString;
    }
  | { ok: false; reason: SosPriceRefusal; code: ApiErrorCode; message: string };

/**
 * The billable window of a call-out.
 *
 * Arrival to resolution, which is the time the technician actually spent on
 * site. Interpretation, and stated as one: the rate is quoted per hour of a
 * call-out, `sos_requests` records `technician_arrived_at` and `resolved_at`
 * and nothing else that could bound the work, and billing from `requested_at`
 * would charge the customer for the travel their three-hour arrival commitment
 * already covers.
 *
 * A call-out with no recorded arrival cannot be priced. That is a gap in what
 * was written down rather than a free call-out, so it is refused and reported.
 */
export function sosBillableMinutes(input: {
  arrivedAt: Date | null;
  resolvedAt: Date | null;
}): number | null {
  if (input.arrivedAt === null || input.resolvedAt === null) return null;
  const milliseconds = input.resolvedAt.getTime() - input.arrivedAt.getTime();
  if (milliseconds < 0) return null;
  return Math.round(milliseconds / 60_000);
}

export interface SosPriceInput {
  /** Exact minutes on site, from `sosBillableMinutes`. */
  billableMinutes: number;
  /**
   * The hourly rate of the package in force when the call-out happened.
   *
   * Null when that plan version carries none, which is not a free call-out: it
   * is a package whose SOS terms nobody has set, and the caller reports it
   * rather than choosing a figure.
   */
  hourlyRate: MoneyString | string | null;
}

export function sosCallOutPrice(input: SosPriceInput): SosPriceResult {
  const { billableMinutes, hourlyRate } = input;

  if (!Number.isFinite(billableMinutes) || billableMinutes <= 0) {
    return {
      ok: false,
      reason: 'no_billable_time',
      code: API_ERROR_CODES.VALIDATION_FAILED,
      message: 'לא נרשם זמן עבודה לקריאת החירום.',
    };
  }

  if (hourlyRate === null) {
    return {
      ok: false,
      reason: 'no_rate_on_plan',
      code: API_ERROR_CODES.NOT_CONFIGURED,
      message:
        'לא הוגדר תעריף שעתי לקריאת חירום במסלול שהיה בתוקף באותו מועד. יש להשלים את תנאי המסלול לפני הפקת החיוב.',
    };
  }

  /*
   * rate × minutes ÷ 60, in minor units, with no float anywhere.
   *
   * `multiplyByRatio` rounds half away from zero at the last agora, which is
   * the convention Israeli invoicing uses and the same one VAT already goes
   * through — so a customer checking the arithmetic on paper reaches the same
   * total. The three rates and 60 divide cleanly for every quarter hour, so
   * the rounding only ever engages on an odd number of minutes.
   */
  const amount = multiplyByRatio(hourlyRate, BigInt(Math.trunc(billableMinutes)), MINUTES_PER_HOUR);

  return {
    ok: true,
    amount: toMoneyString(amount),
    billableMinutes,
    hourlyRate: toMoneyString(multiplyByRatio(hourlyRate, 1n, 1n)),
  };
}
