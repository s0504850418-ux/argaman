import { balanceDirection, isNegative } from '@argaman/business-rules';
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
 * Whether a charge is late (round 2d part 3, item ד): still unpaid, and its
 * due date behind the business day. The staff screens tag it "באיחור"; the
 * customer portal shows the date alone, never the tag (owner ruling,
 * 2026-09-30). A payload from before the field has no due date and is never
 * late — absence of a fact is not a fact.
 */
export function isChargeOverdue(
  charge: Pick<ChargeSummary, 'status' | 'due_date'>,
  today: string,
): boolean {
  return charge.status === 'unpaid' && charge.due_date != null && charge.due_date < today;
}

/**
 * True when the site is owed money rather than owing it.
 *
 * A balance goes negative when credit notes exceed what is unpaid — a credit
 * on a charge that was then paid in full, for instance. Showing it as an
 * amount due would tell a customer to pay money they do not owe.
 */
export function isInCredit(balance: string): boolean {
  return isNegative(balance);
}

export interface BalanceDisplay {
  /** True when the balance is below zero: money the customer holds, not a debt. */
  inCredit: boolean;
  /** "יתרת זכות" for a credit, the owed wording otherwise. */
  label: string;
  /** The amount without its sign, as a decimal string: format it, never negate it. */
  amount: string;
}

/**
 * A site's balance as every screen shows it — the customer portal and the
 * staff finance screens alike (release-gates round, 2026-09-27).
 *
 * The portal already said "יתרת זכות" for a negative balance; the owner's and
 * the site's finance screens put the same figure, minus sign and all, under
 * "חובות פתוחים". One helper now gives the label and the unsigned amount, so a
 * credit reads as a credit wherever it appears. `owed` and `credit` name the
 * two cases in the screen's own words ("יתרה לתשלום", "יתרה פתוחה של הסניף").
 */
export function balanceDisplay(
  balance: string,
  labels: { owed?: string; credit?: string } = {},
): BalanceDisplay {
  const direction = balanceDirection(balance);
  return {
    inCredit: direction.inCredit,
    label: direction.inCredit ? (labels.credit ?? 'יתרת זכות') : (labels.owed ?? 'יתרה לתשלום'),
    amount: direction.amount,
  };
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
