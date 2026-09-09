import { OVERAGE_TOLERANCE_MINUTES } from '@argaman/shared-types';
import type { MoneyString } from '@argaman/shared-types';

import { money, multiplyByRatio, toMoneyString } from './money.ts';

/**
 * Time overage rules.
 *
 * The twenty-minute tolerance is a confirmed business decision: running over by
 * less than that is normal variation in the work, not something the customer
 * is asked to approve and pay for.
 *
 * The cost itself is not derived here. The technician estimates the extra time
 * and its cost, and that is the figure the customer is shown and approves. No
 * hourly rate is stored anywhere in the schema, and inventing a formula would
 * mean the system quoting a number nobody agreed to.
 */

export interface OverageAssessment {
  /** Minutes beyond the planned duration. Never negative. */
  extraMinutes: number;
  /** True when the extra time falls inside the tolerance and is not billable. */
  toleranceApplied: boolean;
  /** Minutes actually chargeable: zero whenever the tolerance applies. */
  billableMinutes: number;
}

export function assessOverage(input: {
  plannedDurationMinutes: number;
  actualDurationMinutes: number;
}): OverageAssessment {
  const extraMinutes = Math.max(
    0,
    Math.round(input.actualDurationMinutes - input.plannedDurationMinutes),
  );
  const toleranceApplied = extraMinutes <= OVERAGE_TOLERANCE_MINUTES;

  return {
    extraMinutes,
    toleranceApplied,
    // The whole overage is waived inside the tolerance, not just the first
    // twenty minutes: it is a threshold for "did this run over at all", which
    // is what makes it a tolerance rather than a free allowance.
    billableMinutes: toleranceApplied ? 0 : extraMinutes,
  };
}

/**
 * The hourly rate implied by an estimate.
 *
 * `overage_approvals.rate_at_time_of_approval` is a snapshot of the rate the
 * decision was made at. Since the schema stores the estimated cost rather than
 * a rate, the rate is derived from what was actually quoted, which keeps the
 * two consistent by construction: the snapshot can never disagree with the
 * figure the customer saw.
 */
export function impliedHourlyRate(input: {
  estimatedExtraCost: MoneyString;
  estimatedExtraMinutes: number;
}): MoneyString {
  if (input.estimatedExtraMinutes <= 0) return toMoneyString(money('0'));
  return toMoneyString(
    multiplyByRatio(input.estimatedExtraCost, 60n, BigInt(Math.round(input.estimatedExtraMinutes))),
  );
}

/**
 * Whether an overage may become a charge yet.
 *
 * Management review is the last gate, and it is unconditional: an approved
 * overage is not a charge until someone in management has looked at it.
 */
export function isChargeable(status: string): boolean {
  return status === 'management_reviewed';
}

/**
 * How the elapsed working time is measured when work was paused and resumed.
 *
 * Pauses are excluded, because the customer is charged for time worked rather
 * than for wall-clock time on site. An unclosed interval counts up to `now`,
 * so a technician who forgot to stop the clock still sees a live figure rather
 * than zero.
 */
export function workedMinutes(
  intervals: readonly { startedAt: Date; endedAt: Date | null }[],
  now: Date,
): number {
  const total = intervals.reduce((sum, interval) => {
    const end = interval.endedAt ?? now;
    return sum + Math.max(0, end.getTime() - interval.startedAt.getTime());
  }, 0);
  return Math.round(total / 60_000);
}
