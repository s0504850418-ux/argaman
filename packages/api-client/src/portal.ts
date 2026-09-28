import type { ApiClient, RequestOptions } from './client.ts';
import type { ListResult, VisitCustomerResponse } from './resources.ts';

/**
 * The customer portal's own two endpoints (owner instruction, round 2a item
 * 8, 2026-09-29): answering the next visit, and the list of documents.
 */

export interface RespondToVisitBody {
  action: 'confirm' | 'request_change';
  /** `YYYY-MM-DD`, a future date; a change request only. */
  requested_date?: string | null;
  note?: string | null;
  /** Doubles as the Idempotency-Key, so a double tap records one answer. */
  client_change_id?: string | null;
}

export interface VisitResponseRecord extends VisitCustomerResponse {
  id: string;
  visit_id: string;
}

/**
 * "אישור" or "שינוי מועד" on an upcoming visit. A change request is refused
 * with `VISIT_CHANGE_WINDOW_CLOSED` less than seven days before the visit.
 */
export async function respondToVisit(
  client: ApiClient,
  visitId: string,
  body: RespondToVisitBody,
  options: RequestOptions = {},
): Promise<VisitResponseRecord> {
  const key = body.client_change_id;
  const response = await client.post<VisitResponseRecord>(
    `/portal/visits/${visitId}/respond`,
    body,
    key == null || key === '' || options.idempotencyKey !== undefined
      ? options
      : { ...options, idempotencyKey: key },
  );
  return response.data;
}

export type PortalDocumentKind = 'visit_report' | 'charge' | 'payment';

/**
 * One row of "מסמכים אחרונים". Not a file: a completed visit (its report), a
 * charge or a payment — records the portal already shows, listed together.
 */
export interface PortalDocument {
  kind: PortalDocumentKind;
  id: string;
  /** The business date, `YYYY-MM-DD`: the visit's day, the day issued, the day paid. */
  date: string;
  site_id: string;
  site_name: string;
  title: string;
  /** Money, a decimal string: a charge's total with VAT, a payment's amount. */
  amount?: string;
  /** On a payment: the charge it settled. */
  charge_id?: string | null;
}

export interface ListPortalDocumentsParams {
  site_id?: string | undefined;
  cursor?: string | null | undefined;
  limit?: number | undefined;
}

/** Newest first, a page at a time. A site employee receives visit reports only. */
export async function listPortalDocuments(
  client: ApiClient,
  params: ListPortalDocumentsParams = {},
  options: RequestOptions = {},
): Promise<ListResult<PortalDocument>> {
  const response = await client.get<{ items: PortalDocument[] }>('/portal/documents', {
    ...options,
    query: { ...params },
  });
  return { items: response.data.items, meta: response.meta };
}
