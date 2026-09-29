import type { QuoteOutcome, QuoteSource } from '@argaman/shared-types';

/** The web's own words for a quote's outcome and origin (`apps/admin-web/src/lib/labels.ts`). */
export const QUOTE_OUTCOME_LABELS: Readonly<Record<QuoteOutcome, string>> = {
  pending: 'ממתינה להחלטת הלקוח',
  accepted: 'התקבלה',
  declined: 'נדחתה',
};

export const QUOTE_SOURCE_LABELS: Readonly<Record<QuoteSource, string>> = {
  technician_identified: 'זוהתה על ידי טכנאי',
  customer_requested: 'בקשת לקוח',
};

/** How a quote's pricing reads in a list: on the price list, or special and approved or not. */
export function pricingLabel(quote: {
  is_standard: boolean;
  management_approved_at: string | null;
}): string {
  if (quote.is_standard) return 'לפי מחירון';
  return quote.management_approved_at === null ? 'מחיר מיוחד · טרם אושר' : 'מחיר מיוחד · אושר';
}
