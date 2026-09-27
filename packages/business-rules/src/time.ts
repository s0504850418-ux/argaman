import { BUSINESS_DAYS, BUSINESS_TIMEZONE } from '@argaman/shared-types';
import type { IsoDate } from '@argaman/shared-types';

/**
 * Business-time helpers.
 *
 * Doc 2 section 7: timestamps are stored UTC and displayed in Asia/Jerusalem,
 * and DST has to be handled correctly rather than assumed away. Israel moves
 * its clocks twice a year, so "the day before the visit at 16:00" is not a
 * fixed offset from any UTC instant — it depends on the date.
 *
 * These functions resolve the offset from the IANA database for the specific
 * instant in question, through Intl, instead of hard-coding +02:00 or +03:00.
 * There is no date library dependency: the whole surface is the handful of
 * operations the cancellation windows and the visit generator actually need.
 */

const partsFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: BUSINESS_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

export interface LocalDateTime {
  year: number;
  /** 1-12. */
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export function toBusinessLocal(instant: Date): LocalDateTime {
  const parts = partsFormatter.formatToParts(instant);
  const lookup = (type: Intl.DateTimeFormatPartTypes): number => {
    const part = parts.find((candidate) => candidate.type === type);
    if (part === undefined) throw new Error(`Missing ${type} while formatting business time.`);
    return Number(part.value);
  };
  // Midnight formats as hour 24 in some environments; normalise it.
  const hour = lookup('hour') % 24;
  return {
    year: lookup('year'),
    month: lookup('month'),
    day: lookup('day'),
    hour,
    minute: lookup('minute'),
    second: lookup('second'),
  };
}

/** The business-local calendar date of an instant, as YYYY-MM-DD. */
export function businessDate(instant: Date): IsoDate {
  const local = toBusinessLocal(instant);
  return formatIsoDate(local.year, local.month, local.day);
}

function formatIsoDate(year: number, month: number, day: number): IsoDate {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}` as IsoDate;
}

/**
 * The first and last calendar day of the business-local month an instant
 * falls in.
 *
 * The owner's home screen reports "this month" and the month turns over at
 * midnight in Jerusalem, not at midnight UTC: a payment recorded at 00:30 on
 * the first is next month's, though the UTC clock still says the previous
 * evening. Anything that bounds a month asks here rather than slicing the ISO
 * string of `new Date()`.
 */
export function businessMonthBounds(instant: Date): { from: IsoDate; to: IsoDate } {
  const local = toBusinessLocal(instant);
  // Day zero of the following month is the last day of this one.
  const lastDay = new Date(Date.UTC(local.year, local.month, 0)).getUTCDate();
  return {
    from: formatIsoDate(local.year, local.month, 1),
    to: formatIsoDate(local.year, local.month, lastDay),
  };
}

/** The wall clock an instant shows in the business timezone, as if it were UTC. */
function wallClockAsUtc(instant: number): number {
  const local = toBusinessLocal(new Date(instant));
  return Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
}

/** The zone's offset from UTC at an instant, in milliseconds (+3h in summer). */
function offsetAt(instant: number): number {
  return wallClockAsUtc(instant) - instant;
}

const DAY_MS = 86_400_000;

/**
 * The UTC instant of a wall-clock time in the business timezone.
 *
 * Two nights a year a wall-clock time is not one instant, and the answer is a
 * rule, stated here and pinned by `tests/unit/dst-transitions.test.ts`:
 *
 *   * **Repeated** — the last Sunday of October, 02:00 summer time becomes
 *     01:00 winter time, so 01:00-01:59 happens twice. The **first** of the
 *     two is meant: 01:30 on 2026-10-25 is 22:30 UTC, not 23:30. That is the
 *     iCalendar rule (RFC 5545, section 3.3.5) and the default of
 *     `Temporal`, and for the one place a person types a time that can land
 *     there — management's departure time on an emergency call — it is the
 *     reading that never bills an hour that may not have been worked.
 *   * **Skipped** — the Friday before the last Sunday of March, 02:00 winter
 *     time becomes 03:00 summer time, so 02:00-02:59 never happens. It is
 *     read with the offset in force before the gap, which lands it the same
 *     distance past the change: 02:30 on 2027-03-26 is 03:30 summer time.
 *     The same rule, RFC 5545 again.
 *
 * Every other wall-clock time has exactly one instant, and this returns it.
 * The offset is never assumed: it is read from the IANA database for the
 * instants either side of the wall clock, through Intl.
 */
export function businessLocalToInstant(date: IsoDate, hour = 0, minute = 0, second = 0): Date {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const target = Date.UTC(year, month - 1, day, hour, minute, second);

  // Israel's clock changes are months apart, so a day either side of the wall
  // clock sees every offset that could apply to it: one, or the two of a change.
  const offsetBefore = offsetAt(target - DAY_MS);
  const offsetAfter = offsetAt(target + DAY_MS);

  // Each offset gives a candidate instant; a candidate counts only if that
  // instant really shows this wall clock. Earliest first: a repeated time is
  // its first occurrence.
  const candidates = [...new Set([offsetBefore, offsetAfter])]
    .map((offset) => target - offset)
    .filter((instant) => wallClockAsUtc(instant) === target)
    .sort((left, right) => left - right);

  const first = candidates[0];
  if (first !== undefined) return new Date(first);

  // No instant shows it: a skipped time, read with the offset before the gap.
  return new Date(target - offsetBefore);
}

export function addDaysToIsoDate(date: IsoDate, days: number): IsoDate {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return formatIsoDate(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate());
}

export function addMonthsToIsoDate(date: IsoDate, months: number): IsoDate {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const targetMonthStart = new Date(Date.UTC(year, month - 1 + months, 1));
  const daysInTargetMonth = new Date(
    Date.UTC(targetMonthStart.getUTCFullYear(), targetMonthStart.getUTCMonth() + 1, 0),
  ).getUTCDate();
  // Clamp, so adding a month to 31 January gives the end of February rather
  // than silently rolling into March.
  const clampedDay = Math.min(day, daysInTargetMonth);
  return formatIsoDate(
    targetMonthStart.getUTCFullYear(),
    targetMonthStart.getUTCMonth() + 1,
    clampedDay,
  );
}

/** Whole calendar days from one business date to another. Negative if earlier. */
export function daysBetweenIsoDates(from: IsoDate, to: IsoDate): number {
  const parse = (value: IsoDate): number => {
    const [year, month, day] = value.split('-').map(Number) as [number, number, number];
    return Date.UTC(year, month - 1, day);
  };
  return Math.round((parse(to) - parse(from)) / 86_400_000);
}

/** Day of week for a business date. 0 is Sunday. */
export function isoDateDayOfWeek(date: IsoDate): number {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/** Sunday to Thursday are working days; Friday and Saturday are not. */
export function isBusinessDay(date: IsoDate): boolean {
  return (BUSINESS_DAYS as readonly number[]).includes(isoDateDayOfWeek(date));
}

export function isValidIsoDate(value: string): value is IsoDate {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number) as [number, number, number];
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}
