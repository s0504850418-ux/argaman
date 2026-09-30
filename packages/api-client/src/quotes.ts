import type { ChecklistItemResult, QuoteOutcome, QuoteSource } from '@argaman/shared-types';

import type { ApiClient, RequestOptions } from './client.ts';
import type { ListResult } from './resources.ts';

/**
 * Quotes, and the checklists a visit is worked through.
 *
 * Neither is negotiated in the system. A quote is closed by telephone and
 * recorded afterwards, so there is no send and no acceptance link; a checklist
 * is filled in as the work is done, and a partial one is normal rather than an
 * error.
 */

export interface QuoteSummary {
  id: string;
  /** Null while the quote belongs to a lead that has not been converted. */
  site_id: string | null;
  site_name: string | null;
  /** Set when the quote was raised against a CRM lead. */
  lead_id: string | null;
  lead_business_name: string | null;
  source: QuoteSource;
  description: string;
  /** False means a price that needs management approval before it can close. */
  is_standard: boolean;
  management_approved_by: string | null;
  management_approved_at: string | null;
  closed_outside_system: boolean;
  closed_by_employee_id: string | null;
  closed_at: string | null;
  outcome: QuoteOutcome;
  /** Money, as a decimal string, or null while nobody has agreed one. */
  agreed_price: string | null;
  created_by_employee_id: string;
  created_at: string;
}

export interface ListQuotesParams {
  site_id?: string | undefined;
  lead_id?: string | undefined;
  outcome?: QuoteOutcome | undefined;
  /** Only the ones still open. Sent only when true. */
  pending_only?: true | undefined;
  cursor?: string | null | undefined;
  limit?: number | undefined;
}

export async function listQuotes(
  client: ApiClient,
  params: ListQuotesParams = {},
  options: RequestOptions = {},
): Promise<ListResult<QuoteSummary>> {
  const response = await client.get<{ items: QuoteSummary[] }>('/quotes', {
    ...options,
    query: { ...params },
  });
  return { items: response.data.items, meta: response.meta };
}

export async function getQuote(
  client: ApiClient,
  quoteId: string,
  options: RequestOptions = {},
): Promise<QuoteSummary> {
  const response = await client.get<QuoteSummary>(`/quotes/${quoteId}`, options);
  return response.data;
}

export interface CreateQuoteBody {
  /** Exactly one of these two. A lead quote has no site until conversion. */
  site_id?: string | null;
  lead_id?: string | null;
  source: QuoteSource;
  description: string;
  is_standard?: boolean;
  /** Money, as a decimal string. */
  agreed_price?: string | null;
  client_change_id?: string | null;
}

export async function createQuote(
  client: ApiClient,
  body: CreateQuoteBody,
  options: RequestOptions = {},
): Promise<QuoteSummary> {
  const response = await client.post<QuoteSummary>('/quotes', body, options);
  return response.data;
}

/** Management sanctioning a non-standard price, before the deal can be closed. */
export async function approveQuote(
  client: ApiClient,
  quoteId: string,
  body: { note?: string | null; client_change_id?: string | null } = {},
  options: RequestOptions = {},
): Promise<QuoteSummary> {
  const response = await client.post<QuoteSummary>(`/quotes/${quoteId}/approve`, body, options);
  return response.data;
}

export interface RecordQuoteOutcomeBody {
  outcome: 'accepted' | 'declined';
  /** Money, as a decimal string. Falls back to the price already on the quote. */
  agreed_price?: string | null;
  note?: string | null;
  client_change_id?: string | null;
}

export async function recordQuoteOutcome(
  client: ApiClient,
  quoteId: string,
  body: RecordQuoteOutcomeBody,
  options: RequestOptions = {},
): Promise<QuoteSummary> {
  const response = await client.post<QuoteSummary>(
    `/quotes/${quoteId}/record-outcome`,
    body,
    options,
  );
  return response.data;
}

// ---------------------------------------------------------------------------
// Preventive maintenance checklists
// ---------------------------------------------------------------------------

export interface ChecklistItem {
  key: string;
  label: string;
}

export interface ChecklistTemplate {
  id: string;
  name: string;
  items: ChecklistItem[];
  is_active: boolean;
  created_by_employee_id: string | null;
  created_at: string;
}

export async function listChecklistTemplates(
  client: ApiClient,
  options: RequestOptions = {},
): Promise<ChecklistTemplate[]> {
  const response = await client.get<{ items: ChecklistTemplate[] }>(
    '/checklist-templates',
    options,
  );
  return response.data.items;
}

export async function createChecklistTemplate(
  client: ApiClient,
  body: { name: string; items: ChecklistItem[] },
  options: RequestOptions = {},
): Promise<ChecklistTemplate> {
  const response = await client.post<ChecklistTemplate>('/checklist-templates', body, options);
  return response.data;
}

export interface UpdateChecklistTemplateBody {
  name?: string | null;
  /** Replaces the whole list. Not a merge. */
  items?: ChecklistItem[] | null;
  /** False retires it: readable on the visits that used it, closed to new ones. */
  is_active?: boolean | null;
}

export async function updateChecklistTemplate(
  client: ApiClient,
  templateId: string,
  body: UpdateChecklistTemplateBody,
  options: RequestOptions = {},
): Promise<ChecklistTemplate> {
  const response = await client.patch<ChecklistTemplate>(
    `/checklist-templates/${templateId}`,
    body,
    options,
  );
  return response.data;
}

export interface ChecklistResultEntry {
  result: ChecklistItemResult;
  note?: string | null;
  /**
   * Who marked this item and when (round 2c part ד.8): stamped by the server
   * inside the results JSON at merge time — the device's action time when the
   * write carried one, the server clock otherwise. Optional throughout:
   * results written before the field existed simply do not have it.
   */
  marked_by_employee_id?: string | null;
  marked_by_name?: string | null;
  marked_at?: string | null;
}

export interface ChecklistInstance {
  id: string;
  visit_id: string;
  template_id: string;
  template_name: string;
  /**
   * The items as they were when this visit's checklist was opened. A later
   * edit of the template never changes them.
   */
  items: { key: string; label: string }[];
  /** Keyed by template item key, and partial by design. */
  results: Record<string, ChecklistResultEntry>;
  completed_at: string | null;
  completed_by_employee_id: string | null;
  version: number;
  created_at: string;
}

export async function listVisitChecklists(
  client: ApiClient,
  visitId: string,
  options: RequestOptions = {},
): Promise<ChecklistInstance[]> {
  const response = await client.get<{ items: ChecklistInstance[] }>(
    `/visits/${visitId}/checklists`,
    options,
  );
  return response.data.items;
}

export interface RecordChecklistBody {
  /**
   * The checklist being written. Null only for marking an "other"
   * preventive-maintenance row (round 2d part 2) — use
   * `markMaintenanceRowDone` for that shape.
   */
  template_id: string | null;
  results: Record<string, { result: ChecklistItemResult; note?: string | null }>;
  completed?: boolean;
  expected_version?: number | null;
  client_change_id?: string | null;
  /**
   * When the marks were made on the device (round 2c part ד.8), an ISO
   * instant. The server stamps the merged items' `marked_at` with it when
   * present and plausible, with its own clock otherwise. Additive: an older
   * client simply never sends it.
   */
  client_timestamp?: string | null;
  /**
   * The preventive-maintenance row this write marks (round 2d part 2). With
   * `completed: true` the server also records the row's cycle — `due_date`
   * names which — and answers with `maintenance_completion` beside the
   * instance.
   */
  plan_row_id?: string | null;
  due_date?: string | null;
}

export async function recordVisitChecklist(
  client: ApiClient,
  visitId: string,
  body: RecordChecklistBody,
  options: RequestOptions = {},
): Promise<ChecklistInstance> {
  const response = await client.post<ChecklistInstance>(
    `/visits/${visitId}/checklists`,
    body,
    options,
  );
  return response.data;
}
