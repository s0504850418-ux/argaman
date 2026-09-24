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

/** `YYYY-MM` of a business date. */
function monthOf(date: IsoDate): string {
  return date.slice(0, 7);
}

function firstOfMonth(month: string): IsoDate {
  return `${month}-01` as IsoDate;
}

/**
 * The dates a month's visits fall on, derived from the plan's monthly count
 * (owner instruction 2026-09-24): **the count is the basis, the spread follows
 * from it.** A "every fourteen days" cadence produced three visits in a month
 * whose plan promised two (the 1st, 15th and 29th); this cannot.
 *
 * The pattern gives the weekday. The month's occurrences of that weekday are
 * the candidates (four or five), and the plan's count is spread over them
 * evenly — occurrence `floor(i × n ÷ k)` for the i-th of k visits. Two a month
 * are the 1st and 3rd occurrence; four are the first four, never a fifth; one
 * is the first. A month with fewer occurrences than the count gets all of
 * them — the weekday cannot be repeated. A custom interval keeps its own
 * cadence, and only the first `k` of it in the month are taken.
 */
export function monthlyVisitDates(input: {
  pattern: RecurringPattern;
  month: string;
  visitsPerMonth: number;
}): IsoDate[] {
  const first = firstOfMonth(input.month);
  const last = addDaysToIsoDate(addMonthsToIsoDate(first, 1), -1);
  const wanted = Math.max(0, Math.trunc(input.visitsPerMonth));
  if (wanted === 0) return [];

  if (input.pattern.frequency === 'custom') {
    return generateVisits({ pattern: { ...input.pattern, active: true }, from: first, to: last })
      .map((visit) => visit.scheduledDate)
      .slice(0, wanted);
  }

  const candidates: IsoDate[] = [];
  for (let date = first; daysBetweenIsoDates(date, last) >= 0; date = addDaysToIsoDate(date, 1)) {
    if (isoDateDayOfWeek(date) === input.pattern.dayOfWeek) candidates.push(date);
  }
  const count = Math.min(wanted, candidates.length);
  const dates: IsoDate[] = [];
  for (let index = 0; index < count; index += 1) {
    dates.push(candidates[Math.floor((index * candidates.length) / count)]!);
  }
  return dates;
}

/**
 * The visits a plan still needs inside a window, month by month.
 *
 * Every calendar month the window touches gets at most `visitsPerMonth`
 * visits in total: visits already on the schedule that month — from any
 * pattern or plan version, passed in `existingDates` — count toward it, and
 * only the missing ones are returned, on the dates `monthlyVisitDates`
 * gives. Deterministic and idempotent: a second run over the same window
 * returns nothing.
 */
export function generateMonthlyVisits(input: {
  pattern: RecurringPattern;
  visitsPerMonth: number;
  from: IsoDate;
  to: IsoDate;
  existingDates?: readonly IsoDate[];
}): GeneratedVisit[] {
  if (!input.pattern.active) return [];
  if (daysBetweenIsoDates(input.from, input.to) < 0) return [];

  const taken = new Set(input.existingDates ?? []);
  const visits: GeneratedVisit[] = [];

  for (
    let month = monthOf(input.from);
    month <= monthOf(input.to);
    month = monthOf(addMonthsToIsoDate(firstOfMonth(month), 1))
  ) {
    let room = input.visitsPerMonth - [...taken].filter((date) => monthOf(date) === month).length;
    if (room <= 0) continue;

    for (const date of monthlyVisitDates({
      pattern: input.pattern,
      month,
      visitsPerMonth: input.visitsPerMonth,
    })) {
      if (room <= 0) break;
      if (daysBetweenIsoDates(input.from, date) < 0 || daysBetweenIsoDates(date, input.to) < 0) {
        continue;
      }
      if (taken.has(date)) continue;
      visits.push({
        scheduledDate: date,
        scheduledStartTime: input.pattern.startTimeLocal,
        plannedDurationMinutes: input.pattern.durationMinutes,
      });
      taken.add(date);
      room -= 1;
    }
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
