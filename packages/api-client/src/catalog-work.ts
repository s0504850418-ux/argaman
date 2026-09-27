import type { ApiClient, RequestOptions } from './client.ts';
import type { ListResult } from './resources.ts';

/**
 * The maintenance catalog at work (DECISIONS.md §40): the quota ledger and
 * the surcharges a customer approves before the work.
 */

export interface QuotaEntry {
  visit_id: string;
  scheduled_date: string;
  actual_start_at: string;
  actual_end_at: string;
  /** The actual time the visit took: what leaves the quota. */
  minutes: number;
  planned_minutes: number;
}

export interface QuotaPeriod {
  site_id: string;
  period_start: string;
  period_end: string;
  plan: { id: string; plan_type: string; visits_per_month: number; hours_per_visit: string } | null;
  /** Null when no plan was in force: no quota, not a quota of zero. */
  granted_minutes: number | null;
  used_minutes: number;
  /** Negative when the month ran over. */
  remaining_minutes: number | null;
  entries: QuotaEntry[];
}

/** A site's quota ledger for a month (the current one by default). */
export async function getSiteQuota(
  client: ApiClient,
  siteId: string,
  period: string | null = null,
  options: RequestOptions = {},
): Promise<QuotaPeriod> {
  const response = await client.get<QuotaPeriod>(`/sites/${siteId}/quota`, {
    ...options,
    query: period === null ? {} : { period },
  });
  return response.data;
}

export type SurchargeStatus = 'pending_approval' | 'approved' | 'declined' | 'cancelled';
export type SurchargeChannel = 'in_app' | 'phone' | 'whatsapp' | 'email' | 'in_person';

export interface SurchargeApplication {
  id: string;
  site_id: string;
  site_name: string;
  surcharge_id: string;
  ticket_id: string | null;
  visit_id: string | null;
  sos_request_id: string | null;
  name: string;
  /** Before VAT; the charge adds VAT on top. */
  amount: string;
  status: SurchargeStatus;
  note: string | null;
  requested_by_name: string | null;
  requested_at: string;
  decided_at: string | null;
  approval_channel: SurchargeChannel | null;
  decided_by_name: string | null;
  recorded_by_name: string | null;
  decline_reason: string | null;
  charge_id: string | null;
}

export interface ListSurchargesParams {
  site_id?: string | undefined;
  ticket_id?: string | undefined;
  visit_id?: string | undefined;
  sos_request_id?: string | undefined;
  status?: SurchargeStatus | undefined;
  cursor?: string | null | undefined;
  limit?: number | undefined;
}

export async function listSurcharges(
  client: ApiClient,
  params: ListSurchargesParams = {},
  options: RequestOptions = {},
): Promise<ListResult<SurchargeApplication>> {
  const response = await client.get<{ items: SurchargeApplication[] }>('/surcharge-applications', {
    ...options,
    query: { ...params },
  });
  return { items: response.data.items, meta: response.meta };
}

export async function requestSurcharge(
  client: ApiClient,
  body: {
    surcharge_id: string;
    ticket_id?: string | null;
    visit_id?: string | null;
    sos_request_id?: string | null;
    note?: string | null;
    client_change_id?: string | null;
  },
  options: RequestOptions = {},
): Promise<SurchargeApplication> {
  const response = await client.post<SurchargeApplication>(
    '/surcharge-applications',
    body,
    options,
  );
  return response.data;
}

/** The account owner decides in the app. */
export async function decideSurchargeAsCustomer(
  client: ApiClient,
  id: string,
  body: { decision: 'approved' | 'declined'; reason?: string | null },
  options: RequestOptions = {},
): Promise<SurchargeApplication> {
  const response = await client.post<SurchargeApplication>(
    `/surcharge-applications/${id}/customer-decision`,
    body,
    options,
  );
  return response.data;
}

/** The office records a decision given by phone, WhatsApp, e-mail or in person. */
export async function recordSurchargeDecision(
  client: ApiClient,
  id: string,
  body: {
    decision: 'approved' | 'declined';
    channel: Exclude<SurchargeChannel, 'in_app'>;
    approver_name: string;
    reason?: string | null;
  },
  options: RequestOptions = {},
): Promise<SurchargeApplication> {
  const response = await client.post<SurchargeApplication>(
    `/surcharge-applications/${id}/record-decision`,
    body,
    options,
  );
  return response.data;
}

export async function cancelSurcharge(
  client: ApiClient,
  id: string,
  options: RequestOptions = {},
): Promise<SurchargeApplication> {
  const response = await client.post<SurchargeApplication>(
    `/surcharge-applications/${id}/cancel`,
    {},
    options,
  );
  return response.data;
}
