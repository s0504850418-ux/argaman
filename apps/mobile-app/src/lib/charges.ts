import { isNegative } from '@argaman/business-rules';
import type { ChargeSummary } from '@argaman/api-client';

/**
 * The three things a customer's finance screen has to work out for itself.
 *
 * Nothing here adds money up. The site's balance is computed by the server —
 * unpaid charges including VAT, less every credit note — and summing the page
 * on the device would produce a second, different figure whenever the list is
 * paginated or a credit note exists. One number, from one place.
 *
 * Business dates are split, never parsed. `new Date('2026-03-01')` attaches
 * midnight UTC to a date that has no time at all, which shows February to
 * anyone east of Greenwich — that is, to everyone using this system.
 */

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

/** How many of the charges on the page are still owed. */
export function unpaidCount(items: readonly ChargeSummary[]): number {
  return items.filter((charge) => charge.status === 'unpaid').length;
}

/**
 * True when the site is owed money rather than owing it.
 *
 * A balance goes negative when credit notes exceed what is unpaid — after a
 * late emergency arrival, for instance. Showing it as an amount due would tell
 * a customer to pay money they do not owe.
 */
export function isInCredit(balance: string): boolean {
  return isNegative(balance);
}

/**
 * The period a plan charge covers, in words.
 *
 * Only a monthly plan charge has one; an overage, an emergency or quoted work
 * is a single event and returns null, so the screen shows its description
 * instead of an empty field.
 */
export function chargePeriod(charge: ChargeSummary): string | null {
  const { billing_period_start: start, billing_period_end: end } = charge;
  if (start === null || end === null) return null;

  const from = splitBusinessDate(start);
  const to = splitBusinessDate(end);
  if (from === null || to === null) return null;

  if (from.year === to.year && from.month === to.month) {
    return `${MONTHS[from.month - 1] ?? ''} ${String(from.year)}`.trim();
  }
  return `${formatBusinessDate(from)} – ${formatBusinessDate(to)}`;
}

interface DateParts {
  year: number;
  month: number;
  day: number;
}

function splitBusinessDate(date: string): DateParts | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (match === null) return null;
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

function formatBusinessDate(parts: DateParts): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${pad(parts.day)}/${pad(parts.month)}/${String(parts.year)}`;
}
