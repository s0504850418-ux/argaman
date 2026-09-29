import { toBusinessLocal } from '@argaman/business-rules';

/**
 * Dates and times as they are read in Israel.
 *
 * Everything the API returns is either an ISO date (`YYYY-MM-DD`, a business
 * day with no timezone at all) or a UTC instant. Neither is what a technician
 * standing in a kitchen wants to read, and rendering a UTC instant with the
 * device's own locale would show the wrong hour to anyone whose phone is set
 * to another timezone — which happens, and is exactly the sort of thing that
 * is noticed only after somebody is an hour late.
 *
 * So instants are converted through the business timezone in
 * `@argaman/business-rules`, the same conversion the server's business rules
 * use, rather than through `toLocaleString`.
 */

const pad = (value: number): string => String(value).padStart(2, '0');

const WEEKDAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'] as const;

const MONTHS = [
  'ינואר',
  'פברואר',
  'מרץ',
  'אפריל',
  'מאי',
  'יוני',
  'יולי',
  'אוגוסט',
  'ספטמבר',
  'אוקטובר',
  'נובמבר',
  'דצמבר',
] as const;

/**
 * Splits an ISO business date, or returns null if it is not one.
 *
 * The shape is checked rather than assumed: splitting on the dash alone would
 * happily turn any three dash-separated words into a date and render them in
 * the wrong order, which looks like a formatting bug and reads like data.
 */
function isoDateParts(date: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (match === null) return null;
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

/** `2026-03-01` becomes `01/03/2026`. */
export function formatIsoDate(date: string): string {
  const parts = isoDateParts(date);
  if (parts === null) return date;
  return `${pad(parts.day)}/${pad(parts.month)}/${String(parts.year)}`;
}

/** `2026-03-01` becomes `יום ראשון, 01/03`. */
export function formatIsoDateLong(date: string): string {
  const parts = isoDateParts(date);
  if (parts === null) return date;
  // Constructed in UTC and read back in UTC: an ISO business date has no time
  // of day, so introducing one would let a timezone shift it by a day.
  const weekday = WEEKDAYS[new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay()];
  return `יום ${weekday ?? ''}, ${pad(parts.day)}/${pad(parts.month)}`.trim();
}

/** The month a business date falls in: `2026-09-23` becomes `ספטמבר 2026`. */
export function formatMonth(date: string): string {
  const parts = isoDateParts(date);
  if (parts === null) return date;
  const name = MONTHS[parts.month - 1];
  return name === undefined ? date : `${name} ${String(parts.year)}`;
}

/** `09:00:00` becomes `09:00`. Times from the API carry no timezone. */
export function formatLocalTime(time: string): string {
  return time.slice(0, 5);
}

/** A UTC instant, shown as the wall-clock time in the business timezone. */
export function formatInstant(iso: string | null): string {
  if (iso === null || iso === '') return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '—';
  const local = toBusinessLocal(parsed);
  return `${pad(local.day)}/${pad(local.month)} ${pad(local.hour)}:${pad(local.minute)}`;
}

/** Just the time part of an instant, for "started at". */
export function formatInstantTime(iso: string | null): string {
  if (iso === null || iso === '') return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '—';
  const local = toBusinessLocal(parsed);
  return `${pad(local.hour)}:${pad(local.minute)}`;
}

/**
 * Groups a decimal string without ever making it a number.
 *
 * Money is `numeric(12,2)` in the schema and a decimal string everywhere above
 * it (Doc 2 section 6). Turning `1234.50` into a number to format it is a round
 * trip through binary floating point, which is the one thing the whole money
 * pipeline is built to avoid — so the thousands separators are inserted by
 * walking the digits instead.
 */
function groupDecimalString(value: string): string {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [whole = '0', fraction] = unsigned.split('.');

  let grouped = '';
  for (let index = 0; index < whole.length; index += 1) {
    const fromEnd = whole.length - index;
    grouped += whole[index];
    if (fromEnd > 1 && fromEnd % 3 === 1) grouped += ',';
  }

  const body = fraction === undefined ? grouped : `${grouped}.${fraction}`;
  return negative ? `-${body}` : body;
}

/** `1234.50` becomes `₪1,234.50`. Anything that is not a decimal is passed through. */
export function formatMoney(value: string | null | undefined): string {
  if (value == null || value === '') return '—';
  if (!/^-?\d+(\.\d+)?$/.test(value)) return value;
  return `₪${groupDecimalString(value)}`;
}

/**
 * `2400.00` becomes `2,400.00`, no currency sign — the value an amount field
 * starts with, so what the owner edits reads like what every screen shows.
 */
export function formatAmount(value: string | null | undefined): string {
  if (value == null || value === '') return '';
  if (!/^-?\d+(\.\d+)?$/.test(value)) return value;
  return groupDecimalString(value);
}

/**
 * An amount as typed, as the decimal string the API takes: `2,400` becomes
 * `2400`. Grouping commas, a shekel sign and spaces go; nothing else is
 * touched, and the API still decides whether what is left is an amount. The
 * web's `normaliseAmount` does the same, so a figure typed on either is read
 * alike.
 */
export function normaliseAmount(value: string): string {
  return value.replace(/[,\s₪]/g, '');
}

/**
 * `08:00:00` plus 120 becomes `10:00` — the other end of a visit's window,
 * for the day card's "08:00–10:00 · שעתיים במסלול" line. Wraps at midnight
 * as a wall clock does; a value that is not a local time is passed through.
 */
export function addMinutesToLocalTime(time: string, minutes: number): string {
  const match = /^(\d{2}):(\d{2})/.exec(time);
  if (match === null) return time;
  const total =
    (((Number(match[1]) * 60 + Number(match[2]) + Math.round(minutes)) % 1440) + 1440) % 1440;
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
}

/** `180` becomes `3 שעות`, `90` becomes `שעה וחצי`. */
export function formatMinutes(minutes: number): string {
  if (minutes < 60) return `${String(minutes)} דקות`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const hoursText = hours === 1 ? 'שעה' : `${String(hours)} שעות`;
  if (rest === 0) return hoursText;
  if (rest === 30) return `${hoursText} וחצי`;
  return `${hoursText} ו-${String(rest)} דקות`;
}
