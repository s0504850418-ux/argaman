import { VISIT_GENERATION_HORIZON_MONTHS } from '@argaman/shared-types';
import type { IsoDate, VisitFrequency } from '@argaman/shared-types';

import {
  addDaysToIsoDate,
  addMonthsToIsoDate,
  businessDate,
  daysBetweenIsoDates,
  isoDateDayOfWeek,
} from './time.ts';

/**
 * Visit generation.
 *
 * Visits are generated six months forward on a rolling basis. Two properties
 * matter more than the arithmetic:
 *
 *   * Deterministic. Every cadence is measured from the pattern's anchor date,
 *     so regenerating produces exactly the same dates. Counting from "today"
 *     instead would make a biweekly schedule drift by a week depending on when
 *     the job happened to run.
 *
 *   * Idempotent. The generator is told which dates already exist and returns
 *     only what is missing, so running the job twice creates nothing twice —
 *     which Doc 2 section 11 requires of every scheduled job.
 */

export interface RecurringPattern {
  frequency: VisitFrequency;
  /** 0 is Sunday. */
  dayOfWeek: number;
  anchorDate: IsoDate;
  /** Required for a custom cadence; the gap in days between visits. */
  intervalDays: number | null;
  startTimeLocal: string;
  durationMinutes: number;
  active: boolean;
}

export interface GeneratedVisit {
  scheduledDate: IsoDate;
  scheduledStartTime: string;
  plannedDurationMinutes: number;
}

function cadenceDays(pattern: RecurringPattern): number {
  switch (pattern.frequency) {
    case 'weekly':
      return 7;
    case 'biweekly':
      return 14;
    case 'custom':
      if (pattern.intervalDays === null || pattern.intervalDays <= 0) {
        throw new RangeError('A custom recurring pattern needs a positive interval in days.');
      }
      return pattern.intervalDays;
  }
}

/**
 * The first occurrence on or after `from`, counted from the anchor so the
 * sequence is the same however far into it generation starts.
 */
function firstOccurrenceOnOrAfter(pattern: RecurringPattern, from: IsoDate, step: number): IsoDate {
  // Move the anchor onto the pattern's weekday first, so a pattern anchored on
  // any date still lands on the day it says it does.
  const anchorDayOfWeek = isoDateDayOfWeek(pattern.anchorDate);
  const offsetToWeekday =
    pattern.frequency === 'custom' ? 0 : (pattern.dayOfWeek - anchorDayOfWeek + 7) % 7;
  const alignedAnchor = addDaysToIsoDate(pattern.anchorDate, offsetToWeekday);

  const gap = daysBetweenIsoDates(alignedAnchor, from);
  if (gap <= 0) return alignedAnchor;

  const steps = Math.ceil(gap / step);
  return addDaysToIsoDate(alignedAnchor, steps * step);
}

/**
 * The dates a pattern produces inside a window.
 *
 * `existingDates` is what the schedule already holds; anything in it is
 * skipped, which is what makes regeneration safe to run repeatedly and safe to
 * run after a plan change that only rewrites the future.
 */
export function generateVisits(input: {
  pattern: RecurringPattern;
  from: IsoDate;
  to: IsoDate;
  existingDates?: readonly IsoDate[];
}): GeneratedVisit[] {
  if (!input.pattern.active) return [];

  const step = cadenceDays(input.pattern);
  const taken = new Set(input.existingDates ?? []);
  const visits: GeneratedVisit[] = [];

  let date = firstOccurrenceOnOrAfter(input.pattern, input.from, step);
  // A guard against a malformed pattern producing an unbounded loop; the real
  // bound is the date window.
  let iterations = 0;

  while (daysBetweenIsoDates(date, input.to) >= 0 && iterations < 1000) {
    iterations += 1;
    if (!taken.has(date)) {
      visits.push({
        scheduledDate: date,
        scheduledStartTime: input.pattern.startTimeLocal,
        plannedDurationMinutes: input.pattern.durationMinutes,
      });
    }
    date = addDaysToIsoDate(date, step);
  }

  return visits;
}

/** The rolling six-month window the generator fills, starting from today. */
export function generationWindow(now: Date): { from: IsoDate; to: IsoDate } {
  const from = businessDate(now);
  return { from, to: addMonthsToIsoDate(from, VISIT_GENERATION_HORIZON_MONTHS) };
}

/**
 * Which existing visits a plan change may rewrite.
 *
 * Only scheduled visits in the future. A completed visit is history, one in
 * progress is somebody's afternoon, and a past cancellation is a record of
 * what happened — none of them are rewritten when the plan changes.
 */
export function isRewritableByPlanChange(visit: {
  status: string;
  scheduledDate: IsoDate;
  now: Date;
}): boolean {
  if (visit.status !== 'scheduled') return false;
  return daysBetweenIsoDates(businessDate(visit.now), visit.scheduledDate) > 0;
}

/**
 * How many visits a frozen plan still owes for a month.
 *
 * A freeze reduces service but guarantees a floor, so the site is never left
 * with fewer visits than the minimum that was negotiated.
 */
export function guaranteedVisitsForMonth(plan: {
  planType: string;
  visitsPerMonth: number;
  minVisitsGuaranteed: number | null;
}): number {
  if (plan.planType !== 'frozen') return plan.visitsPerMonth;
  return Math.max(plan.visitsPerMonth, plan.minVisitsGuaranteed ?? 0);
}
