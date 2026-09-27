import {
  TECHNICIAN_HOUR_COST_MIN_FIELD_CREW_EXPENSES,
  TECHNICIAN_HOUR_COST_MIN_WORKED_HOURS,
} from '@argaman/shared-types';
import type { HourCostInsufficientReason, MoneyString } from '@argaman/shared-types';

import { money, multiplyByRatio, sum, toMoneyString } from './money.ts';

/**
 * The technician hour cost: computed, never typed in (DECISIONS.md §41,
 * owner instruction 2026-09-27, part D.6).
 *
 *     hour cost = field-crew costs in the month ÷ hours actually worked in it
 *
 * Field-crew costs are the expenses classified fixed / field_crew and dated
 * in the month. Hours actually worked are completed visits (their actual end
 * minus their actual start) and SOS calls with both an arrival and a
 * departure — never planned time. The caller measures both; this decides
 * whether they are enough to divide, and divides.
 *
 * Money stays in minor units throughout: the division is a ratio of bigints
 * rounded half away from zero, the same rounding every other amount uses.
 */

const SECONDS_PER_HOUR = 3600n;

export interface HourCostInput {
  /** Every field-crew expense amount dated in the period, as decimal strings. */
  fieldCrewAmounts: readonly string[];
  /** Seconds actually worked: completed visits plus attended SOS calls. */
  workedSeconds: bigint;
}

export type HourCostResult =
  | {
      status: 'computed';
      /** Per worked hour, to the agora. */
      amount: MoneyString;
      reasons: [];
    }
  | {
      status: 'insufficient_data';
      amount: null;
      /** Every floor the period is under, never just the first. */
      reasons: HourCostInsufficientReason[];
    };

/** Hours to two decimals, rounded half up: "23.50". A duration, not money. */
export function secondsToHours(seconds: bigint): string {
  if (seconds < 0n) throw new RangeError('A worked duration cannot be negative.');
  const hundredths = (seconds * 100n * 2n + SECONDS_PER_HOUR) / (SECONDS_PER_HOUR * 2n);
  const whole = hundredths / 100n;
  const fraction = (hundredths % 100n).toString().padStart(2, '0');
  return `${whole.toString()}.${fraction}`;
}

export function technicianHourCost(input: HourCostInput): HourCostResult {
  const reasons: HourCostInsufficientReason[] = [];
  if (input.fieldCrewAmounts.length < TECHNICIAN_HOUR_COST_MIN_FIELD_CREW_EXPENSES) {
    reasons.push('too_few_field_crew_expenses');
  }
  if (input.workedSeconds < BigInt(TECHNICIAN_HOUR_COST_MIN_WORKED_HOURS) * SECONDS_PER_HOUR) {
    reasons.push('too_few_worked_hours');
  }
  // The floor on hours also guarantees the division below is never by zero.
  if (reasons.length > 0) return { status: 'insufficient_data', amount: null, reasons };

  const total = sum(input.fieldCrewAmounts.map((amount) => money(amount)));
  return {
    status: 'computed',
    amount: toMoneyString(multiplyByRatio(total, SECONDS_PER_HOUR, input.workedSeconds)),
    reasons: [],
  };
}
