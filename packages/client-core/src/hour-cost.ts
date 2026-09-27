import type { TechnicianHourCost } from '@argaman/api-client';
import { HOUR_COST_INSUFFICIENT_REASON_LABELS, labelFor } from '@argaman/shared-types';

/**
 * How the technician hour cost and the cash flow read on screen
 * (DECISIONS.md §41), the same on the web and on the phone. Each surface
 * passes its own money formatter; the words are defined once here.
 */

/** What the screen says instead of a number in a month without enough data. */
export const HOUR_COST_NOT_ENOUGH_DATA = 'אין מספיק נתונים';

/** The mark beside a figure the owner typed in. Never shown in the computed figure's place. */
export const HOUR_COST_ENTERED_BY_HAND = 'הוזן ידנית';

/** Where the figure comes from: "עלויות צוות שטח X ÷ Y שעות מ-N ביקורים ו-M קריאות". */
export function hourCostDerivation(
  derivation: TechnicianHourCost['derivation'],
  formatMoney: (value: string) => string,
): string {
  return (
    `עלויות צוות שטח ${formatMoney(derivation.field_crew_total)}` +
    ` (${String(derivation.field_crew_expense_count)} שורות)` +
    ` ÷ ${derivation.worked_hours} שעות` +
    ` מ-${String(derivation.visit_count)} ביקורים שהסתיימו` +
    ` ו-${String(derivation.sos_count)} קריאות חירום`
  );
}

/** Why a month has no number, every reason it is under. */
export function hourCostInsufficientReasons(reasons: readonly string[]): string {
  return reasons
    .map((reason) => labelFor(HOUR_COST_INSUFFICIENT_REASON_LABELS, reason))
    .join(' · ');
}

/** The headline: the computed figure per hour, or the words for none. */
export function hourCostHeadline(
  computed: TechnicianHourCost['computed'],
  formatMoney: (value: string) => string,
): string {
  return computed.status === 'computed' && computed.amount !== null
    ? `${formatMoney(computed.amount)} לשעה`
    : HOUR_COST_NOT_ENOUGH_DATA;
}

/** The line under a typed-in figure: why, who, and when. */
export function hourCostOverrideHint(
  override: NonNullable<TechnicianHourCost['override']>,
  formatInstant: (iso: string) => string,
): string {
  return `${HOUR_COST_ENTERED_BY_HAND} · ${override.reason} · ${override.set_by_name}, ${formatInstant(override.set_at)}`;
}
