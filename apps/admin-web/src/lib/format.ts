import { toBusinessLocal } from '@argaman/business-rules';

/**
 * Values as an office in Jerusalem reads them.
 *
 * Three kinds of value arrive from the API and each is formatted differently
 * on purpose:
 *
 *   * a **business date** (`YYYY-MM-DD`) has no time and no timezone, so it is
 *     split rather than parsed. Handing it to `new Date()` would attach
 *     midnight UTC to it and show the previous day to anyone east of Greenwich,
 *     which is everyone using this system.
 *   * an **instant** is UTC and is converted through the business timezone with
 *     the same helper the server's business rules use, not through the
 *     browser's locale. The office should read the hour a technician arrived,
 *     not the hour on the laptop of whoever opened the screen.
 *   * **money** is a decimal string end to end (Doc 2 §6). It is grouped by
 *     string surgery, because turning it into a number to format it is exactly
 *     the round trip through binary floating point the whole schema avoids.
 *
 * The technician app has its own copy of the date helpers. Sharing them would
 * mean importing a React Native package into a Next server bundle, and the two
 * present differently anyway: a phone shows `01/03`, an office screen has room
 * for the year and the weekday.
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

const EMPTY = '—';

function isoDateParts(date: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (match === null) return null;
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

/** `2026-03-01` becomes `01/03/2026`. */
export function formatDate(date: string | null | undefined): string {
  if (date == null || date === '') return EMPTY;
  const parts = isoDateParts(date);
  if (parts === null) return date;
  return `${pad(parts.day)}/${pad(parts.month)}/${String(parts.year)}`;
}

/** `2026-03-01` becomes `יום ראשון, 01/03/2026`. */
export function formatDateLong(date: string | null | undefined): string {
  if (date == null || date === '') return EMPTY;
  const parts = isoDateParts(date);
  if (parts === null) return date;
  // Built and read back in UTC: a business date has no time of day, so giving
  // it one lets a timezone move it to the day before.
  const weekday = WEEKDAYS[new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay()];
  return `יום ${weekday ?? ''}, ${formatDate(date)}`.trim();
}

/** The month a business date falls in: `2026-09-23` becomes `ספטמבר 2026`. */
export function formatMonth(date: string | null | undefined): string {
  if (date == null || date === '') return EMPTY;
  const parts = isoDateParts(date);
  if (parts === null) return date;
  const name = MONTHS[parts.month - 1];
  return name === undefined ? date : `${name} ${String(parts.year)}`;
}

/** `09:00:00` becomes `09:00`. A time from the API carries no timezone. */
export function formatTime(time: string | null | undefined): string {
  if (time == null || time === '') return EMPTY;
  return time.slice(0, 5);
}

/** A UTC instant as the wall clock read in Jerusalem: `01/03/2026 14:30`. */
export function formatInstant(iso: string | null | undefined): string {
  if (iso == null || iso === '') return EMPTY;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return EMPTY;
  const local = toBusinessLocal(parsed);
  return `${pad(local.day)}/${pad(local.month)}/${String(local.year)} ${pad(local.hour)}:${pad(local.minute)}`;
}

/** The date half of an instant, in Jerusalem. */
export function formatInstantDate(iso: string | null | undefined): string {
  if (iso == null || iso === '') return EMPTY;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return EMPTY;
  const local = toBusinessLocal(parsed);
  return `${pad(local.day)}/${pad(local.month)}/${String(local.year)}`;
}

/**
 * Groups a decimal money string: `1234.50` becomes `1,234.50`.
 *
 * Never through a number. `parseFloat` is banned repository-wide for this
 * reason, and `Number()` would be the same mistake spelled differently.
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

/** `1234.50` becomes `₪1,234.50`. */
export function formatMoney(value: string | null | undefined): string {
  if (value == null || value === '') return EMPTY;
  if (!/^-?\d+(\.\d+)?$/.test(value)) return value;
  return `₪${groupDecimalString(value)}`;
}

/**
 * `2400.00` becomes `2,400.00`, with no currency sign — for the value an
 * amount field starts with, so what the office edits reads like what every
 * screen shows. `moneyField` strips the commas again on the way back.
 */
export function formatAmount(value: string | null | undefined): string {
  if (value == null || value === '') return '';
  if (!/^-?\d+(\.\d+)?$/.test(value)) return value;
  return groupDecimalString(value);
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

/** Whatever the value is, or an em dash. Keeps empty cells from looking broken. */
export function orDash(value: string | number | null | undefined): string {
  if (value == null) return EMPTY;
  const text = typeof value === 'number' ? String(value) : value;
  return text === '' ? EMPTY : text;
}
