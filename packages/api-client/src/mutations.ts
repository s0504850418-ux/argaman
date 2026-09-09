import type {
  AttachmentTag,
  TicketPriority,
  TicketStatus,
  VisitStatus,
} from '@argaman/shared-types';

import type { ApiClient, RequestOptions } from './client.ts';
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
  client_change_id?: string | null;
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
  /** The storage key to upload the bytes to. Generated server-side, never chosen here. */
  upload_path: string;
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
  tickets: {
    id: string;
    title: string;
    description: string | null;
    status: TicketStatus;
    priority: TicketPriority;
    version: number;
    has_after_photo: boolean;
  }[];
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
