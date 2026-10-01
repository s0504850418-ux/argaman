import type {
  AttachmentTag,
  TicketPriority,
  TicketStatus,
  VisitStatus,
} from '@argaman/shared-types';

import type { ApiClient, RequestOptions } from './client.ts';
import type { MaintenanceDoneEntry, MaintenanceDueEntry } from './maintenance-plans.ts';
import type { TicketSummary, VisitSummary } from './resources.ts';

/**
 * The state-changing endpoints.
 *
 * Kept apart from the reads because they share one rule the reads do not: each
 * carries a `client_change_id`, which OFFLINE_SYNC_SPEC.md section 3 makes the
 * queue key on the device and API_CONTRACTS.md section 5 makes the idempotency
 * key on the server. One value, two jobs, so a change made with no signal and
 * replayed on reconnect is the same operation rather than a second one.
 *
 * Callers that generate a `client_change_id` should pass it as the request's
 * `idempotencyKey` too. The helpers below do that automatically when the body
 * carries one, so the two cannot drift apart by being set in only one place.
 */

function withKey(
  body: { client_change_id?: string | null },
  options: RequestOptions,
): RequestOptions {
  const key = body.client_change_id;
  if (key == null || key === '' || options.idempotencyKey !== undefined) return options;
  return { ...options, idempotencyKey: key };
}

export interface CreateTicketBody {
  site_id: string;
  visit_id?: string | null;
  title: string;
  description?: string | null;
  priority?: TicketPriority;
  estimated_minutes?: number | null;
  /** Staff only: the catalog tier the work is planned against. */
  maintenance_tier_id?: string | null;
  client_change_id?: string | null;
}

/** Plans a ticket against a catalog tier, or clears it (DECISIONS.md §40). */
export async function setTicketTier(
  client: ApiClient,
  ticketId: string,
  body: { maintenance_tier_id: string | null },
  options: RequestOptions = {},
): Promise<TicketSummary> {
  const response = await client.patch<TicketSummary>(`/tickets/${ticketId}/tier`, body, options);
  return response.data;
}

export async function createTicket(
  client: ApiClient,
  body: CreateTicketBody,
  options: RequestOptions = {},
): Promise<TicketSummary> {
  const response = await client.post<TicketSummary>('/tickets', body, withKey(body, options));
  return response.data;
}

export interface UpdateTicketStatusBody {
  status: TicketStatus;
  incomplete_reason?: string | null;
  visit_id?: string | null;
  note?: string | null;
  /**
   * The version the client last saw.
   *
   * Present for a change made offline, where it is the optimistic concurrency
   * check from OFFLINE_SYNC_SPEC.md section 4 — a mismatch is a conflict to
   * resolve, never a silent overwrite of whoever got there first.
   */
  expected_version?: number | null;
  client_change_id?: string | null;
}

export async function updateTicketStatus(
  client: ApiClient,
  ticketId: string,
  body: UpdateTicketStatusBody,
  options: RequestOptions = {},
): Promise<TicketSummary> {
  const response = await client.patch<TicketSummary>(
    `/tickets/${ticketId}/status`,
    body,
    withKey(body, options),
  );
  return response.data;
}

export interface CancelTicketBody {
  reason?: string | null;
  client_change_id?: string | null;
}

export async function cancelTicket(
  client: ApiClient,
  ticketId: string,
  body: CancelTicketBody = {},
  options: RequestOptions = {},
): Promise<TicketSummary> {
  const response = await client.post<TicketSummary>(
    `/tickets/${ticketId}/cancel`,
    body,
    withKey(body, options),
  );
  return response.data;
}

export interface CreateAttachmentBody {
  file_name: string;
  declared_mime_type: string;
  file_size_bytes: number;
  tag?: AttachmentTag;
  client_change_id?: string | null;
}

export interface CreatedAttachment {
  id: string;
  ticket_id: string;
  /** The storage key. Generated server-side, never chosen here. */
  upload_path: string;
  /**
   * A short-lived URL to PUT the bytes to, and the vendor token that goes with
   * it. Null in a deployment configured without an object store, where the
   * record still exists so the ticket can still be closed.
   */
  upload_url: string | null;
  upload_token: string | null;
  upload_status: string;
  tag: string;
}

/**
 * Registers an attachment before its bytes exist.
 *
 * The record and the binary are created separately so a technician with no
 * signal can still satisfy the mandatory-completion-photo rule: the record
 * makes the ticket closable, and the image follows through the photo queue
 * that OFFLINE_SYNC_SPEC.md section 6 keeps apart from the data queue.
 */
export async function createTicketAttachment(
  client: ApiClient,
  ticketId: string,
  body: CreateAttachmentBody,
  options: RequestOptions = {},
): Promise<CreatedAttachment> {
  const response = await client.post<CreatedAttachment>(
    `/tickets/${ticketId}/attachments`,
    body,
    withKey(body, options),
  );
  return response.data;
}

/** Confirms the bytes arrived. Until this runs, a done ticket is not fully synced. */
export async function confirmTicketAttachment(
  client: ApiClient,
  ticketId: string,
  attachmentId: string,
  options: RequestOptions = {},
): Promise<{ id: string; upload_status: string }> {
  const response = await client.post<{ id: string; upload_status: string }>(
    `/tickets/${ticketId}/attachments/${attachmentId}/confirm`,
    {},
    options,
  );
  return response.data;
}

/**
 * Cancels a visit.
 *
 * A thin alias for the status route: the server delegates it to the same
 * handler with `cancelled`, so the cancellation window and the role rules in
 * STATE_MACHINES.md §2 are enforced in exactly one place. The reason is saved
 * on the visit (`cancelled_reason`) and in the audit entry since 2026-09-24,
 * and staff see it on the visit; a customer does not.
 */
export async function cancelVisit(
  client: ApiClient,
  visitId: string,
  body: { reason?: string | null; client_change_id?: string | null } = {},
  options: RequestOptions = {},
): Promise<{ id: string; site_id: string; status: VisitStatus; version: number }> {
  const response = await client.post<{
    id: string;
    site_id: string;
    status: VisitStatus;
    version: number;
  }>(`/visits/${visitId}/cancel`, body, withKey(body, options));
  return response.data;
}

export interface UpdateVisitStatusBody {
  status: VisitStatus;
  expected_version?: number | null;
  client_change_id?: string | null;
}

export async function updateVisitStatus(
  client: ApiClient,
  visitId: string,
  body: UpdateVisitStatusBody,
  options: RequestOptions = {},
): Promise<{ id: string; site_id: string; status: VisitStatus; version: number }> {
  const response = await client.patch<{
    id: string;
    site_id: string;
    status: VisitStatus;
    version: number;
  }>(`/visits/${visitId}/status`, body, withKey(body, options));
  return response.data;
}

/** One visit as it appears in a technician's day, with the work on it. */
export interface DayVisit extends VisitSummary {
  /**
   * The site's contact person, for the day card's "התקשר" (owner instruction,
   * round 2a item 7, 2026-09-29). Only `GET /technicians/:id/day` carries
   * them; optional because a day cached on the phone before the field existed
   * must still render, and null when the site has none.
   */
  contact_name?: string | null;
  contact_phone?: string | null;
  /** The business owner, the fallback contact (finding 1, 2026-10-01). */
  owner_contact_name?: string | null;
  owner_contact_phone?: string | null;
  tickets: {
    id: string;
    title: string;
    description: string | null;
    status: TicketStatus;
    priority: TicketPriority;
    version: number;
    has_after_photo: boolean;
    /**
     * The employee who opened the ticket (round 2c part ד): a field-added item
     * is recognised by it. Optional — serialised by a parallel wave; a day
     * cached before then carries none.
     */
    created_by_employee_id?: string | null;
    /**
     * The visit this ticket was left unfinished on, when the completion of
     * that visit carried it here automatically (round 2c part ד.6) — the app
     * shows "הועבר מביקור קודם". Null for a ticket that was never carried;
     * optional because a day cached before the field existed has none.
     */
    carried_from_visit_id?: string | null;
  }[];
  /**
   * The preventive-maintenance rows whose cycle reached this visit, and the
   * ones already marked on it (round 2d part 2). Optional: a day cached on
   * the phone before the fields existed carries none.
   */
  maintenance_due?: MaintenanceDueEntry[];
  maintenance_done?: MaintenanceDoneEntry[];
}

export interface TechnicianDay {
  date: string;
  visits: DayVisit[];
}

/**
 * A technician's whole day in one read.
 *
 * Nested rather than one request per visit, because a device about to lose
 * connectivity should need one round trip: OFFLINE_SYNC_SPEC.md section 2
 * caches today plus the next two days, and three requests is a cache that
 * fills, thirty is one that does not.
 */
export async function getTechnicianDay(
  client: ApiClient,
  employeeId: string,
  date: string,
  options: RequestOptions = {},
): Promise<TechnicianDay> {
  const response = await client.get<TechnicianDay>(`/technicians/${employeeId}/day`, {
    ...options,
    query: { date },
  });
  return response.data;
}

/** One visit with the work on it, as the technician's visit screen shows it. */
/** One technician on the visit, as staff read it (round 2b item 10). */
export interface VisitAssignmentInfo {
  employee_id: string;
  full_name: string;
  phone: string | null;
  role_on_visit: string;
}

export interface VisitDetail extends DayVisit {
  /** Every ticket on the visit has reached done, incomplete or cancelled. */
  all_tickets_terminal: boolean;
  /** Staff only: when and why the visit was cancelled (saved since 2026-09-24). */
  cancelled_at?: string | null;
  cancelled_reason?: string | null;
  /**
   * Staff only (round 2b item 10, additive): the technicians on the visit,
   * primary first — empty when nobody is assigned. Optional because a
   * customer's read and a copy cached on the phone before the field existed
   * carry none.
   */
  assignments?: VisitAssignmentInfo[];
}

export async function getVisit(
  client: ApiClient,
  visitId: string,
  options: RequestOptions = {},
): Promise<VisitDetail> {
  const response = await client.get<VisitDetail>(`/visits/${visitId}`, options);
  return response.data;
}

/** The "טופל" mark as the server answered it (round 2b item 8, 2026-09-29). */
export interface VisitChangeResolutionRecord {
  id: string;
  visit_id: string;
  resolved_at: string;
  resolved_by_name: string;
  note: string | null;
}

/**
 * Marks the visit's open change request handled — "טופל" — with an optional
 * note the portal shows the customer (owner instruction, round 2b item 8).
 * Owner and office only. Refused with `INVALID_STATUS_TRANSITION` when the
 * visit's latest customer answer is not an open change request.
 */
export async function resolveVisitChangeRequest(
  client: ApiClient,
  visitId: string,
  body: { note?: string | null; client_change_id?: string | null } = {},
  options: RequestOptions = {},
): Promise<VisitChangeResolutionRecord> {
  const response = await client.post<VisitChangeResolutionRecord>(
    `/visits/${visitId}/change-request/resolve`,
    body,
    options,
  );
  return response.data;
}

/**
 * A short-lived link to an attachment's bytes.
 *
 * Issued per request, after the same read check the ticket itself gets. There
 * is no durable URL to cache: a link that outlived the permission that
 * produced it would be a permission that cannot be revoked.
 */
export async function getTicketAttachmentUrl(
  client: ApiClient,
  ticketId: string,
  attachmentId: string,
  options: RequestOptions = {},
): Promise<{ url: string; expires_in: number }> {
  const response = await client.get<{ url: string; expires_in: number }>(
    `/tickets/${ticketId}/attachments/${attachmentId}/url`,
    options,
  );
  return response.data;
}
