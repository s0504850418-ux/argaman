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

/**
 * The UTC instant of a wall-clock time in the business timezone.
 *
 * Solved by trial rather than by an offset table: guess UTC, see what wall
 * clock that produces locally, and correct by the difference. Two passes
 * settle it even across a DST boundary, where the offset used for the guess is
 * not the offset that ends up applying.
 */
export function businessLocalToInstant(date: IsoDate, hour = 0, minute = 0, second = 0): Date {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const target = Date.UTC(year, month - 1, day, hour, minute, second);

  let guess = new Date(target);
  for (let pass = 0; pass < 2; pass += 1) {
    const local = toBusinessLocal(guess);
    const producedUtc = Date.UTC(
      local.year,
      local.month - 1,
      local.day,
      local.hour,
      local.minute,
      local.second,
    );
    const drift = target - producedUtc;
    if (drift === 0) break;
    guess = new Date(guess.getTime() + drift);
  }
  return guess;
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
