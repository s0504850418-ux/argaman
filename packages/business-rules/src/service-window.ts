import {
  BUSINESS_DAYS,
  BUSINESS_HOURS_END_LOCAL,
  BUSINESS_HOURS_START_LOCAL,
  SOS_ARRIVAL_SLA_HOURS,
} from '@argaman/shared-types';

import {
  addDaysToIsoDate,
  businessDate,
  businessLocalToInstant,
  isoDateDayOfWeek,
  toBusinessLocal,
} from './time.ts';
import type { IsoDate } from '@argaman/shared-types';

/**
 * A site's service window, and the moment an emergency commitment starts.
 *
 * DECISIONS.md sections 37 and 38 (owner, 2026-09-27). The window is a weekly
 * schedule, day by day, on the Jerusalem wall clock. The default is Sunday to
 * Thursday, 07:00 to 21:00; Friday and Saturday are closed. A site's contract
 * terms may replace the schedule, and may give it night coverage — the whole
 * of each of its service days. Friday is never a service day: Argaman does not
 * work on Friday at all, and the database refuses a schedule that opens it.
 *
 * So a night, a Friday and a Saturday are one mechanism, not three
 * corrections: the commitment starts when the call is opened if that moment is
 * inside the site's window, and otherwise when the window next opens.
 *
 * `sosCommitmentStart` is **the** function. The arrival target written on the
 * call, the reminder schedule and its ceiling, and the late-arrival flag all
 * read from it; nothing else in the system computes a commitment.
 */

/** One day of a weekly schedule, local wall clock, "HH:MM". `close` may be "24:00". */
export interface ServiceDay {
  open: string;
  close: string;
}

/** Seven entries indexed by weekday, 0 = Sunday. Null: closed that day. */
export type ServiceSchedule = readonly (ServiceDay | null)[];

export interface ServiceWindow {
  schedule: ServiceSchedule;
  /** Each of the schedule's open days is served around the clock. */
  nightCoverage: boolean;
  /** Where the window came from: the default, or the site's contract terms. */
  source: 'default' | 'contract';
}

export const FRIDAY = 5;
const MINUTES_PER_DAY = 24 * 60;

/** Sunday to Thursday, 07:00 to 21:00 — Doc 2 section 7's business hours. */
export const DEFAULT_SERVICE_SCHEDULE: ServiceSchedule = Array.from({ length: 7 }, (_, weekday) =>
  (BUSINESS_DAYS as readonly number[]).includes(weekday)
    ? { open: BUSINESS_HOURS_START_LOCAL, close: BUSINESS_HOURS_END_LOCAL }
    : null,
);

export const DEFAULT_SERVICE_WINDOW: ServiceWindow = {
  schedule: DEFAULT_SERVICE_SCHEDULE,
  nightCoverage: false,
  source: 'default',
};

/**
 * The window a site's contract terms give it.
 *
 * An empty field means the default, never "no window" (the owner: "שדה ריק =
 * מחירון, לא אפס"): no terms, or terms with no schedule, keep the default
 * schedule; night coverage applies to whichever schedule is in force.
 */
export function serviceWindowOf(
  terms: { service_schedule: ServiceSchedule | null; night_coverage: boolean } | null,
): ServiceWindow {
  if (terms === null) return DEFAULT_SERVICE_WINDOW;
  return {
    schedule: terms.service_schedule ?? DEFAULT_SERVICE_SCHEDULE,
    nightCoverage: terms.night_coverage,
    source: 'contract',
  };
}

function minutesOf(clock: string): number {
  const [hours, minutes] = clock.split(':').map(Number) as [number, number];
  return hours * 60 + minutes;
}

/** The open interval of one weekday in minutes from local midnight, or null. */
function dayInterval(
  window: ServiceWindow,
  weekday: number,
): { open: number; close: number } | null {
  // Friday is closed whatever a schedule says; the database refuses such a
  // schedule, and this is the second lock on the same door.
  if (weekday === FRIDAY) return null;
  const day = window.schedule[weekday] ?? null;
  if (day === null) return null;
  if (window.nightCoverage) return { open: 0, close: MINUTES_PER_DAY };
  return { open: minutesOf(day.open), close: minutesOf(day.close) };
}

/** The local date and the wall-clock minute of the day (DST-safe: read, not subtracted). */
function localMinute(instant: Date): { date: IsoDate; minute: number } {
  const local = toBusinessLocal(instant);
  return { date: businessDate(instant), minute: local.hour * 60 + local.minute };
}

/** Whether an instant falls inside the window: `[open, close)` on its local day. */
export function withinServiceWindow(instant: Date, window: ServiceWindow): boolean {
  const { date, minute } = localMinute(instant);
  const interval = dayInterval(window, isoDateDayOfWeek(date));
  return interval !== null && minute >= interval.open && minute < interval.close;
}

/**
 * The next moment the window opens strictly after `instant`'s local minute,
 * searching a fortnight ahead. A schedule with no open day cannot exist (the
 * database requires one), so running out is a programming error.
 */
export function nextServiceWindowOpening(instant: Date, window: ServiceWindow): Date {
  const { date, minute } = localMinute(instant);
  for (let offset = 0; offset <= 14; offset += 1) {
    const day = addDaysToIsoDate(date, offset);
    const interval = dayInterval(window, isoDateDayOfWeek(day));
    if (interval === null) continue;
    if (offset === 0 && interval.open <= minute) continue;
    return businessLocalToInstant(day, Math.floor(interval.open / 60), interval.open % 60);
  }
  throw new Error('A service window with no open day cannot start a commitment.');
}

/**
 * התחלת_התחייבות(זמן_פתיחה, סניף) — the owner's function, DECISIONS.md §38:
 *
 *   the opening time, if it falls inside the site's service window;
 *   otherwise the opening of the site's next service window.
 */
export function sosCommitmentStart(openedAt: Date, window: ServiceWindow): Date {
  return withinServiceWindow(openedAt, window)
    ? openedAt
    : nextServiceWindowOpening(openedAt, window);
}

export interface SosArrivalCommitment {
  /** When the three hours start. */
  commitmentStart: Date;
  /** The arrival commitment: the start plus `SOS_ARRIVAL_SLA_HOURS`. */
  arrivalTarget: Date;
  /** False when the call was opened outside the window and its clock waits for it. */
  openedInsideWindow: boolean;
}

/** The commitment for a call opened now at a site with this window. */
export function sosArrivalCommitment(openedAt: Date, window: ServiceWindow): SosArrivalCommitment {
  const commitmentStart = sosCommitmentStart(openedAt, window);
  return {
    commitmentStart,
    arrivalTarget: new Date(commitmentStart.getTime() + SOS_ARRIVAL_SLA_HOURS * 3_600_000),
    openedInsideWindow: commitmentStart.getTime() === openedAt.getTime(),
  };
}
