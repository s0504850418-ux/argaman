import { API_ERROR_CODES, SOS_HOURLY_RATE, SOS_MINIMUM_CHARGE } from '@argaman/shared-types';
import type { ApiErrorCode, MoneyString } from '@argaman/shared-types';

import { compare, money, multiplyByRatio, toMoneyString } from './money.ts';

/**
 * What an emergency call-out costs.
 *
 * The business price is confirmed: **500 ILS per hour, with 500 ILS as the
 * minimum charge.** Both figures live in `@argaman/shared-types` beside every
 * other policy number, and neither is derived from anything.
 *
 * What is confirmed covers more of the range than it first appears. The
 * minimum and one hour are the same figure, so every call-out of an hour or
 * less is 500 — there is no rounding question there, because the minimum
 * already answers it. Whole hours beyond the first are the rate multiplied by
 * the hours, which is arithmetic rather than policy.
 *
 * The gap is narrow and real: **a partial hour beyond the first**. Ninety
 * minutes is 750 if partial hours are billed as they run, 1000 if they round
 * up to the next hour, and 875 if they round to the nearest quarter. All three
 * are ordinary practice, all three produce a different invoice, and no frozen
 * document chooses one. So this function prices what the confirmed decision
 * covers and refuses the rest by name.
 *
 * That refusal is deliberately visible rather than convenient. The billing run
 * reports such a call-out as a problem with its reason, exactly as it reports
 * an accepted quote with no price, and the office sees an emergency waiting on
 * a decision rather than an invoice somebody guessed at.
 */

/**
 * The one open business decision in SOS pricing, named so it can be searched
 * for and so a report can point at it.
 */
export const SOS_PARTIAL_HOUR_POLICY = {
  status: 'undecided',
  question:
    'How is a partial hour beyond the first billed — as it runs, rounded up to the next hour, ' +
    'or rounded to the nearest part of an hour?',
  affects:
    'Any SOS call-out whose billable time is more than 60 minutes and not a whole number of hours.',
} as const;

/** Minutes in the hour the rate is quoted against. Not a policy knob. */
const MINUTES_PER_HOUR = 60;

export type SosPriceRefusal =
  'no_billable_time' | 'arrival_or_resolution_missing' | 'partial_hour_rule_undecided';

export type SosPriceResult =
  | {
      ok: true;
      amount: MoneyString;
      /** Whole hours the price was computed from. */
      billableHours: number;
      /** True when the 500 minimum decided the figure rather than the rate. */
      minimumApplied: boolean;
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

export function sosCallOutPrice(billableMinutes: number): SosPriceResult {
  if (!Number.isFinite(billableMinutes) || billableMinutes <= 0) {
    return {
      ok: false,
      reason: 'no_billable_time',
      code: API_ERROR_CODES.VALIDATION_FAILED,
      message: 'לא נרשם זמן עבודה לקריאת החירום.',
    };
  }

  // At or under an hour the minimum decides it, and the minimum happens to be
  // the hourly rate — so there is no partial-hour question to answer here.
  if (billableMinutes <= MINUTES_PER_HOUR) {
    return {
      ok: true,
      amount: SOS_MINIMUM_CHARGE as MoneyString,
      billableHours: 1,
      minimumApplied: true,
    };
  }

  if (billableMinutes % MINUTES_PER_HOUR !== 0) {
    return {
      ok: false,
      reason: 'partial_hour_rule_undecided',
      code: API_ERROR_CODES.NOT_CONFIGURED,
      message:
        'לא הוגדר כיצד מחויבת שעה חלקית בקריאת חירום. יש להשלים את ההחלטה העסקית לפני הפקת החיוב.',
    };
  }

  const hours = billableMinutes / MINUTES_PER_HOUR;
  const byRate = multiplyByRatio(SOS_HOURLY_RATE, BigInt(hours), 1n);

  // The minimum is never below the rate for one hour, so this can only bind on
  // a future change to either figure. Checked anyway, because "minimum charge"
  // means exactly that and a silent regression here would undercharge.
  const minimumBinds = compare(byRate, SOS_MINIMUM_CHARGE) < 0;

  return {
    ok: true,
    amount: minimumBinds ? (SOS_MINIMUM_CHARGE as MoneyString) : toMoneyString(byRate),
    billableHours: hours,
    minimumApplied: minimumBinds,
  };
}

/** The rate as a money value, for anything that needs to show it. */
export function sosHourlyRate(): MoneyString {
  return toMoneyString(money(SOS_HOURLY_RATE));
}
