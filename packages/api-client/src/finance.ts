import type { ChargeStatus, ChargeType } from '@argaman/shared-types';

import type { ApiClient, RequestOptions } from './client.ts';
import type { ListResult } from './resources.ts';

/**
 * Charges, payments, credit notes, the billing run and the dashboard.
 *
 * Every amount is a decimal string and stays one all the way to the screen.
 * The moment a money value becomes a JavaScript number it has been through
 * binary floating point, which is exactly what a `numeric(12,2)` schema and a
 * repository-wide ban on `parseFloat` exist to prevent.
 *
 * A charge freezes its terms in `plan_snapshot` when it is issued, so a plan
 * that changes afterwards never rewrites an invoice that was already sent.
 */

export interface ChargeSummary {
  id: string;
  site_id: string;
  charge_type: ChargeType;
  /** The overage, quote or plan the charge was raised from. */
  source_id: string;
  /** Money, as decimal strings. `total` is amount + VAT. */
  amount: string;
  vat_amount: string;
  total: string;
  /** The terms as they stood when the charge was issued. */
  plan_snapshot: unknown;
  description: string | null;
  /** Business dates, on a plan charge only. */
  billing_period_start: string | null;
  billing_period_end: string | null;
  status: ChargeStatus;
  payment_method: string | null;
  paid_at: string | null;
  /**
   * The business date payment is due (round 2d part 3, item ד). Optional for
   * a payload cached before the field; the staff screens tag an unpaid charge
   * past it "באיחור", the portal shows the date alone.
   */
  due_date?: string;
  created_at: string;
}

export interface ChargePayment {
  amount: string;
  method: string;
  paid_at: string;
  note: string | null;
}

export interface ChargeCreditNote {
  amount: string;
  reason: string;
  issued_at: string;
}

export interface ChargeDetail extends ChargeSummary {
  /** At most one: a charge is settled in full or not at all. */
  payments: ChargePayment[];
  credit_notes: ChargeCreditNote[];
  /**
   * The credits against this charge, summed, and whether they are more than
   * the charge's total with VAT (DECISIONS.md §31). Computed by the server so
   * no screen adds money up. Optional for a server older than the fields.
   */
  credited_total?: string;
  credits_exceed_charge?: boolean;
}

export interface SiteCharges {
  items: ChargeSummary[];
  /**
   * What the site owes in total, not what this page shows.
   *
   * Unpaid charges including VAT, less every credit note for the site. It can
   * be negative when the credits exceed what is owed.
   */
  outstanding_balance: string;
  next_cursor: string | null;
}

export interface ListChargesParams {
  status?: ChargeStatus | undefined;
  from?: string | undefined;
  to?: string | undefined;
  cursor?: string | null | undefined;
  limit?: number | undefined;
}

export async function listSiteCharges(
  client: ApiClient,
  siteId: string,
  params: ListChargesParams = {},
  options: RequestOptions = {},
): Promise<SiteCharges> {
  const response = await client.get<{ items: ChargeSummary[]; outstanding_balance: string }>(
    `/sites/${siteId}/charges`,
    { ...options, query: { ...params } },
  );
  return {
    items: response.data.items,
    outstanding_balance: response.data.outstanding_balance,
    next_cursor: response.meta.next_cursor ?? null,
  };
}

/** A charge in the cross-customer list, carrying the names its row shows. */
export interface CrossChargeSummary extends ChargeSummary {
  site_name: string;
  customer_id: string;
  customer_name: string;
}

export interface ListAllChargesParams extends ListChargesParams {
  customer_id?: string | undefined;
  site_id?: string | undefined;
  charge_type?: ChargeType | undefined;
}

/**
 * Every customer's charges in one keyset-paged list (round 2d part 3,
 * item ב) — what the cross-customer screens read instead of sweeping the
 * per-site lists. Employee-only; the matrix leaves it with the owner.
 */
export async function listAllCharges(
  client: ApiClient,
  params: ListAllChargesParams = {},
  options: RequestOptions = {},
): Promise<{ items: CrossChargeSummary[]; next_cursor: string | null }> {
  const response = await client.get<{ items: CrossChargeSummary[] }>('/charges', {
    ...options,
    query: { ...params },
  });
  return { items: response.data.items, next_cursor: response.meta.next_cursor ?? null };
}

export async function getSiteCharge(
  client: ApiClient,
  siteId: string,
  chargeId: string,
  options: RequestOptions = {},
): Promise<ChargeDetail> {
  const response = await client.get<ChargeDetail>(`/sites/${siteId}/charges/${chargeId}`, options);
  return response.data;
}

export interface RecordPaymentBody {
  /** Must equal the charge's total exactly: no partial payments exist. */
  amount: string;
  method: string;
  note?: string | null;
  client_change_id?: string | null;
}

export async function recordChargePayment(
  client: ApiClient,
  chargeId: string,
  body: RecordPaymentBody,
  options: RequestOptions = {},
): Promise<ChargeSummary> {
  const response = await client.post<ChargeSummary>(`/charges/${chargeId}/payment`, body, options);
  return response.data;
}

export interface CreateCreditNoteBody {
  site_id: string;
  /** Omitted for a credit against the site rather than one charge. */
  related_charge_id?: string | null;
  /** Money, as a decimal string, always positive: it is applied as a deduction. */
  amount: string;
  reason: string;
  /** Ignored since 2026-09-24: the ceiling has no override (DECISIONS.md §31). */
  exceeds_charge_approved?: boolean | null;
  client_change_id?: string | null;
}

export interface CreditNote {
  id: string;
  site_id: string;
  related_charge_id: string | null;
  amount: string;
  reason: string;
  issued_at: string;
}

export async function createCreditNote(
  client: ApiClient,
  body: CreateCreditNoteBody,
  options: RequestOptions = {},
): Promise<CreditNote> {
  const response = await client.post<CreditNote>('/credit-notes', body, options);
  return response.data;
}

/** One credit in the owner's list, with the names a cross-site row needs. */
export interface CreditNoteSummary extends CreditNote {
  site_name: string;
  customer_name: string;
  issued_by_name: string | null;
}

/**
 * Every credit issued, newest first — including the general ones tied to no
 * charge (round 2d part 3, item א). Owner only.
 */
export async function listCreditNotes(
  client: ApiClient,
  params: {
    site_id?: string | undefined;
    cursor?: string | null | undefined;
    limit?: number | undefined;
  } = {},
  options: RequestOptions = {},
): Promise<{ items: CreditNoteSummary[]; next_cursor: string | null }> {
  const response = await client.get<{ items: CreditNoteSummary[] }>('/credit-notes', {
    ...options,
    query: { ...params },
  });
  return { items: response.data.items, next_cursor: response.meta.next_cursor ?? null };
}

export interface BillingRunBody {
  /** Any day in the month to bill. Absent means the month in progress. */
  period_start?: string | null;
  site_id?: string | null;
  client_change_id?: string | null;
}

export interface BillingRunResult {
  period: { start: string; end: string };
  /**
   * The month before, completed alongside the run when the server clock chose
   * the anchor (the owner's completion rule, finding 3א). Optional for a
   * server older than the field.
   */
  completion_period?: { start: string; end: string } | null;
  /** The issued charges summed, before VAT and with it (finding 14). */
  total_amount?: string;
  total_with_vat?: string;
  sources: string[];
  charges_issued: number;
  /** Sources skipped because they were billed already. A rerun says so. */
  already_billed: number;
  /**
   * The skipped sources one by one, each with the charge already standing for
   * it and the amount it was issued at. Optional: a server before 2026-09-27
   * does not send it.
   */
  skipped?: {
    charge_type: ChargeType;
    site_id: string;
    source_id: string;
    existing_charge_id: string | null;
    existing_amount: string | null;
  }[];
  issued: {
    charge_id: string;
    site_id: string;
    charge_type: ChargeType;
    source_id: string;
    amount: string;
    vat_amount: string;
    /**
     * True on an SOS charge whose technician arrived from the fourth hour: the
     * charge is waiting on an owner_admin credit-note decision. A flag and
     * never an amount.
     */
    compensation_due: boolean;
  }[];
  /** Sources that could not be billed, each with the reason. Never a count. */
  problems: { charge_type: ChargeType; source_id: string; reason: string }[];
}

export async function runBilling(
  client: ApiClient,
  body: BillingRunBody = {},
  options: RequestOptions = {},
): Promise<BillingRunResult> {
  const response = await client.post<BillingRunResult>('/billing/run', body, options);
  return response.data;
}

/** The preview's answer is the run's answer, marked read-only. */
export interface BillingPreviewResult extends BillingRunResult {
  preview: true;
}

/**
 * What the run would issue right now, priced by the run itself and rolled
 * back (finding 14) — the numbers the confirm dialog shows. Same permission
 * as the run button.
 */
export async function previewBilling(
  client: ApiClient,
  params: { period_start?: string | null; site_id?: string | null } = {},
  options: RequestOptions = {},
): Promise<BillingPreviewResult> {
  const query: Record<string, string> = {};
  if (params.period_start != null) query['period_start'] = params.period_start;
  if (params.site_id != null) query['site_id'] = params.site_id;
  const response = await client.get<BillingPreviewResult>('/billing/preview', {
    ...options,
    query,
  });
  return response.data;
}

/** One active site's plan version in the expected billing. */
export interface ExpectedBillingRow {
  site_id: string;
  site_name: string;
  /** The business the branch belongs to (finding 3.2). Optional for an older payload. */
  customer_id?: string;
  customer_name?: string;
  plan_id: string;
  plan_type: string;
  monthly_price: string;
  valid_from: string;
  billable: boolean;
}

export interface FinancialDashboard {
  period: { from: string | null; to: string | null };
  receivables: {
    /**
     * ERD.md §8's formula summed over the sites, debts and credits netted.
     * Kept for older clients; a screen showing "חובות פתוחים" reads
     * `owed_total`, which a credit never reduces.
     */
    outstanding_balance: string;
    /** What the sites in debt owe, with VAT: the positive balances only (added 2026-09-27). */
    owed_total: string;
    owed_site_count: number;
    /** What the sites in credit hold, as a positive amount — "יתרות זכות" (added 2026-09-27). */
    credit_total: string;
    credit_site_count: number;
    by_site: {
      site_id: string;
      site_name: string;
      /** Signed: below zero is a credit. Show it through `balanceDisplay` (client-core). */
      outstanding_balance: string;
      /** True when the balance is below zero (added 2026-09-27). */
      in_credit: boolean;
    }[];
  };
  charges: {
    /** Every charge created in the window as one figure, before VAT. Not what was received. */
    charge_count: number;
    net_total: string;
    vat_total: string;
    by_type: {
      charge_type: string;
      status: string;
      charge_count: number;
      net_total: string;
      vat_total: string;
    }[];
  };
  expenses: {
    total: string;
    by_category: { category_name: string; total: string; expense_count: number }[];
  };
  credit_notes: { issued_total: string; issued_count: number };
  /** Money received inside the window: the payments ledger, not the charges. */
  receipts: {
    /** What arrived, with VAT: a payment settles a charge in full. */
    total: string;
    /** The same money before VAT, from the charges the payments settled. */
    net_total: string;
    vat_total: string;
    payment_count: number;
    by_site: { site_id: string; site_name: string; total: string; payment_count: number }[];
    items: {
      id: string;
      charge_id: string;
      site_id: string;
      site_name: string;
      amount: string;
      net_amount: string;
      vat_amount: string;
      method: string;
      paid_at: string;
    }[];
  };
  /**
   * תזרים: money in against money out for the window (DECISIONS.md §41).
   * Never "profit": what came in is gross, with VAT, as received; what went
   * out is the expenses as recorded.
   */
  cash_flow: {
    money_in: string;
    money_in_includes_vat: true;
    payment_count: number;
    money_out: string;
    expense_count: number;
    difference: string;
  };
  /** What the plans in force today bill each month. Never leads or quotes. */
  expected_billing: {
    as_of: string;
    monthly_total: string;
    plan_count: number;
    by_site: ExpectedBillingRow[];
    /**
     * The plans in force on the first of next month — what the billing run on
     * that day issues (billing is in advance, DECISIONS.md §2). Differs from
     * the figures above when a version changes on the 1st (added 2026-09-27).
     */
    next_period: {
      period_start: string;
      monthly_total: string;
      plan_count: number;
      by_site: ExpectedBillingRow[];
    };
  };
}

/**
 * The figures the documents define, and no others.
 *
 * There is no margin, no revenue recognition and no trend here because no
 * document defines one. A number nobody specified is a number nobody can
 * check, and it would be read as fact the moment it appeared on a screen.
 */
export async function getFinancialDashboard(
  client: ApiClient,
  params: { from?: string | undefined; to?: string | undefined } = {},
  options: RequestOptions = {},
): Promise<FinancialDashboard> {
  const response = await client.get<FinancialDashboard>('/financial-dashboard', {
    ...options,
    query: { ...params },
  });
  return response.data;
}

/** Re-exported so a screen can type a page of charges without two imports. */
export type ChargeList = ListResult<ChargeSummary>;
