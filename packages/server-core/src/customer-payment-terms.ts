import {
  DEFAULT_PAYMENT_TERMS,
  businessDate,
  periodOfRow,
  versionStatusOn,
} from '@argaman/business-rules';
import type { PaymentTerms } from '@argaman/business-rules';
import type { IsoDate } from '@argaman/shared-types';

import type { SqlExecutor } from './database.ts';
import { toIsoString } from './pagination.ts';
import { inEffectOnSql } from './versions-sql.ts';

/**
 * A customer's payment terms, read (owner instruction, 2026-09-27, in answer
 * to the navigation round's report: "תנאי תשלום לפי חוזה").
 *
 * Versioned by date exactly as `site_contract_terms` is. A customer with no
 * version yet is not an error: `termsOf` gives `DEFAULT_PAYMENT_TERMS`, the
 * same 30-day rule `owner-attention.ts` already used before this field
 * existed, so nothing about who is flagged late changes until the office
 * sets real terms for that customer.
 */

export interface CustomerPaymentTermsRow {
  id: string;
  customer_id: string;
  billing_method: 'monthly' | 'per_charge';
  invoice_day_of_month: number | null;
  due_day_of_month: number | null;
  due_days_after_charge: number | null;
  /** Display only — never auto-charged. */
  late_fee_percent: string | null;
  /** Flag only — never auto-enforced. */
  credit_limit: string | null;
  notes: string | null;
  valid_from: IsoDate;
  valid_to: IsoDate | null;
  change_reason: string | null;
  created_by_employee_id: string;
  created_by_name: string | null;
  created_at: Date;
}

const TERMS_COLUMNS = `t.id, t.customer_id, t.billing_method, t.invoice_day_of_month,
       t.due_day_of_month, t.due_days_after_charge,
       t.late_fee_percent::text as late_fee_percent, t.credit_limit::text as credit_limit,
       t.notes, t.valid_from::text as valid_from, t.valid_to::text as valid_to, t.change_reason,
       t.created_by_employee_id,
       (select e.full_name from public.employees e where e.id = t.created_by_employee_id) as created_by_name,
       t.created_at`;

/** The version in force on a business date, or null when the customer had none. */
export async function paymentTermsInForce(
  sql: SqlExecutor,
  customerId: string,
  onDate: IsoDate,
): Promise<CustomerPaymentTermsRow | null> {
  const rows = await sql.query<CustomerPaymentTermsRow>(
    `select ${TERMS_COLUMNS}
       from public.customer_payment_terms t
      where t.customer_id = $1 and ${inEffectOnSql('t', '$2::date')}`,
    [customerId, onDate],
  );
  return rows[0] ?? null;
}

/** One version by id — the snapshot a charge carries. */
export async function loadCustomerPaymentTerms(
  sql: SqlExecutor,
  id: string | null,
): Promise<CustomerPaymentTermsRow | null> {
  if (id === null) return null;
  const rows = await sql.query<CustomerPaymentTermsRow>(
    `select ${TERMS_COLUMNS} from public.customer_payment_terms t where t.id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

/** Every version of a customer, newest first. */
export async function listCustomerPaymentTerms(
  sql: SqlExecutor,
  customerId: string,
): Promise<CustomerPaymentTermsRow[]> {
  return sql.query<CustomerPaymentTermsRow>(
    `select ${TERMS_COLUMNS}
       from public.customer_payment_terms t
      where t.customer_id = $1
      order by t.valid_from desc`,
    [customerId],
  );
}

/** The row as the business-rules `PaymentTerms` shape, or the default when there is none. */
export function termsOf(row: CustomerPaymentTermsRow | null): PaymentTerms {
  if (row === null) return DEFAULT_PAYMENT_TERMS;
  const common = {
    late_fee_percent: row.late_fee_percent === null ? null : Number(row.late_fee_percent),
    credit_limit: row.credit_limit === null ? null : Number(row.credit_limit),
  };
  if (row.billing_method === 'monthly') {
    return {
      billing_method: 'monthly',
      invoice_day_of_month: row.invoice_day_of_month!,
      due_day_of_month: row.due_day_of_month!,
      ...common,
    };
  }
  return {
    billing_method: 'per_charge',
    due_days_after_charge: row.due_days_after_charge!,
    ...common,
  };
}

/**
 * The terms a charge issued now for `siteId`'s customer should be frozen
 * under, and the business date it is issued on.
 */
export async function paymentTermsForCharge(
  sql: SqlExecutor,
  siteId: string,
  issuedAt: Date,
): Promise<{ terms: PaymentTerms; issueDate: IsoDate; source: 'customer' | 'default' }> {
  const issueDate = businessDate(issuedAt);
  const rows = await sql.query<{ customer_id: string }>(
    `select customer_id from public.sites where id = $1`,
    [siteId],
  );
  const customerId = rows[0]?.customer_id;
  if (customerId === undefined)
    return { terms: DEFAULT_PAYMENT_TERMS, issueDate, source: 'default' };
  const row = await paymentTermsInForce(sql, customerId, issueDate);
  return { terms: termsOf(row), issueDate, source: row === null ? 'default' : 'customer' };
}

/**
 * The wire shape of one version. With `onDate`, it carries `status` — where
 * the version stands on that business date, from the one rule (release-gates
 * round, 2026-09-27) — so no screen works it out from `valid_to`.
 */
export function serialiseCustomerPaymentTerms(terms: CustomerPaymentTermsRow, onDate?: IsoDate) {
  return {
    ...(onDate === undefined ? {} : { status: versionStatusOn(periodOfRow(terms), onDate) }),
    id: terms.id,
    customer_id: terms.customer_id,
    billing_method: terms.billing_method,
    invoice_day_of_month: terms.invoice_day_of_month,
    due_day_of_month: terms.due_day_of_month,
    due_days_after_charge: terms.due_days_after_charge,
    late_fee_percent: terms.late_fee_percent,
    credit_limit: terms.credit_limit,
    notes: terms.notes,
    valid_from: terms.valid_from,
    valid_to: terms.valid_to,
    change_reason: terms.change_reason,
    created_by_employee_id: terms.created_by_employee_id,
    created_by_name: terms.created_by_name,
    created_at: toIsoString(terms.created_at),
  };
}
