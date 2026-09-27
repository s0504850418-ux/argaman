import type { IsoDate } from '@argaman/shared-types';

import { addDaysToIsoDate, addMonthsToIsoDate } from './time.ts';

/**
 * Payment terms per customer (owner instruction, 2026-09-27, in answer to
 * the navigation round's report: "תנאי תשלום לפי חוזה" — terms vary by the
 * customer's own contract, not one number for every customer).
 *
 * Replaces the `PAYMENT_LATE_AFTER_DAYS` placeholder in
 * `owner-attention.ts` (server-core). A charge freezes the terms that
 * applied when it was issued — same rule as `plan_snapshot` already
 * freezing plan terms — so a later change to a customer's payment terms
 * never rewrites an already-issued charge's due date.
 *
 * Late fee and credit limit are display/flag only (owner-confirmed
 * 2026-09-27): nothing in this module creates a charge or blocks work.
 */

interface PaymentTermsCommon {
  /** Display only — never auto-charged. */
  late_fee_percent?: number | null;
  /** Flag only — never auto-enforced. */
  credit_limit?: number | null;
}

export interface MonthlyPaymentTerms extends PaymentTermsCommon {
  billing_method: 'monthly';
  /** Day of month (1-28) a period's charges are considered invoiced. */
  invoice_day_of_month: number;
  /** Day of the month *after* invoicing that payment is due by — a fixed calendar date, not a day count. */
  due_day_of_month: number;
}

export interface PerChargePaymentTerms extends PaymentTermsCommon {
  billing_method: 'per_charge';
  /** Net days from the charge's own issue date. */
  due_days_after_charge: number;
}

export type PaymentTerms = MonthlyPaymentTerms | PerChargePaymentTerms;

/**
 * No payment-terms version on file for the customer yet: today's behaviour,
 * unchanged. Same "absence is a fallback, never a zero" pattern
 * `site_contract_terms` already uses for `service_schedule`/`agreed_sos_rate`.
 */
export const DEFAULT_PAYMENT_TERMS: PerChargePaymentTerms = {
  billing_method: 'per_charge',
  due_days_after_charge: 30,
};

function dateAtDayOfMonth(year: number, month: number, day: number): IsoDate {
  // Clamp exactly like addMonthsToIsoDate does: day 31 in a 30-day month
  // lands on that month's last real day rather than rolling into the next.
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const clamped = Math.min(day, daysInMonth);
  const yyyy = String(year).padStart(4, '0');
  const mm = String(month).padStart(2, '0');
  const dd = String(clamped).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}` as IsoDate;
}

function nextOccurrenceOfDayOfMonth(from: IsoDate, dayOfMonth: number): IsoDate {
  const [year, month] = from.split('-').map(Number) as [number, number, number];
  const thisMonth = dateAtDayOfMonth(year, month, dayOfMonth);
  return thisMonth >= from ? thisMonth : addMonthsToIsoDate(thisMonth, 1);
}

/**
 * The due date for a charge issued on `chargeIssueDate`, under `terms`.
 *
 * `per_charge`: net-X days from the charge itself.
 * `monthly`: the charge's period is invoiced on the next occurrence of
 * `invoice_day_of_month` on or after the issue date, and is due by
 * `due_day_of_month` of the month after that invoice date.
 */
export function computeChargeDueDate(chargeIssueDate: IsoDate, terms: PaymentTerms): IsoDate {
  if (terms.billing_method === 'per_charge') {
    return addDaysToIsoDate(chargeIssueDate, terms.due_days_after_charge);
  }
  const invoiceDate = nextOccurrenceOfDayOfMonth(chargeIssueDate, terms.invoice_day_of_month);
  const [dueYear, dueMonth] = addMonthsToIsoDate(invoiceDate, 1).split('-').map(Number) as [
    number,
    number,
    number,
  ];
  return dateAtDayOfMonth(dueYear, dueMonth, terms.due_day_of_month);
}

/**
 * The late fee on an overdue amount, under `terms`. Null when the customer
 * has no late-fee percent set. Display/calculation only — never charged
 * automatically.
 */
export function computeLateFee(overdueAmount: number, terms: PaymentTerms): number | null {
  const percent = terms.late_fee_percent;
  if (percent == null) return null;
  return Math.round(overdueAmount * (percent / 100) * 100) / 100;
}

/**
 * Whether an open balance is over the customer's credit limit. False when
 * no limit is set. Flag only — never blocks anything automatically.
 */
export function isOverCreditLimit(openBalance: number, terms: PaymentTerms): boolean {
  const limit = terms.credit_limit;
  if (limit == null) return false;
  return openBalance > limit;
}
