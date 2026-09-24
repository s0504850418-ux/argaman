import type { SosStatus } from '@argaman/shared-types';

import type { ApiClient, RequestOptions } from './client.ts';
import type { ListResult } from './resources.ts';

/**
 * Emergency call-outs.
 *
 * Every response on this resource is the same record, whichever verb produced
 * it, so one type covers the list, the reads and all four transitions. That is
 * deliberate on the server's side and worth preserving here: a screen that
 * claims a call and a screen that lists them are looking at the same thing.
 *
 * `compensation_due` is a flag and never an amount. A late arrival from the
 * fourth hour flags the charge; what it is worth is an `owner_admin` judgement
 * recorded as a credit note, and no document prices it.
 */
export interface SosSummary {
  id: string;
  site_id: string;
  site_name: string;
  /** Null at a site with no visit history: the office routes it by hand. */
  assigned_employee_id: string | null;
  claimed_by_employee_id: string | null;
  escalated_to_employee_id: string | null;
  status: SosStatus;
  description: string | null;
  /** ISO instants. */
  requested_at: string;
  arrival_target_at: string;
  claimed_at: string | null;
  en_route_at: string | null;
  technician_arrived_at: string | null;
  escalated_at: string | null;
  resolved_at: string | null;
  compensation_due: boolean;
  /**
   * When the reminders stopped because nobody took the call three hours after
   * its arrival target (DECISIONS.md §30). Null while it is being reminded
   * about, or once somebody has it. Optional for a server older than the field.
   */
  manual_handling_required_at?: string | null;
  /**
   * Closed without service (DECISIONS.md §33): who, when, why, and whether the
   * arrival target had already been missed. Null otherwise; optional for a
   * server older than the fields.
   */
  closed_by_employee_id?: string | null;
  closed_by_name?: string | null;
  closed_at?: string | null;
  closure_reason?: string | null;
  arrival_target_missed?: boolean | null;
  version: number;
}

/** One line of the escalation journal. */
export interface SosEvent {
  event_type: string;
  previous_state: string | null;
  new_state: string | null;
  detail: string | null;
  occurred_at: string;
}

export interface SosDetail extends SosSummary {
  events: SosEvent[];
}

export interface ListSosParams {
  site_id?: string | undefined;
  status?: SosStatus | undefined;
  /**
   * Excludes resolved calls.
   *
   * Sent only when true. The server coerces the query value, and any non-empty
   * string — `false` included — coerces to true, so the absence of the
   * parameter is the only way to say "no".
   */
  open_only?: true | undefined;
  /**
   * The urgent assignment queue: emergencies at a site with no visit history,
   * created unassigned and waiting for a person to route them. Sent only when
   * true, for the same reason as `open_only`.
   */
  unassigned?: true | undefined;
  cursor?: string | null | undefined;
  limit?: number | undefined;
}

export async function listSos(
  client: ApiClient,
  params: ListSosParams = {},
  options: RequestOptions = {},
): Promise<ListResult<SosSummary>> {
  const response = await client.get<{ items: SosSummary[] }>('/sos', {
    ...options,
    query: { ...params },
  });
  return { items: response.data.items, meta: response.meta };
}

export async function getSos(
  client: ApiClient,
  sosId: string,
  options: RequestOptions = {},
): Promise<SosDetail> {
  const response = await client.get<SosDetail>(`/sos/${sosId}`, options);
  return response.data;
}

export interface CreateSosBody {
  site_id: string;
  description: string;
  /** Left out, the server routes to the site's regular technician. */
  assigned_employee_id?: string | null;
  client_change_id?: string | null;
}

export async function createSos(
  client: ApiClient,
  body: CreateSosBody,
  options: RequestOptions = {},
): Promise<SosSummary> {
  const response = await client.post<SosSummary>('/sos', body, options);
  return response.data;
}

export async function claimSos(
  client: ApiClient,
  sosId: string,
  body: { client_change_id?: string | null } = {},
  options: RequestOptions = {},
): Promise<SosSummary> {
  const response = await client.post<SosSummary>(`/sos/${sosId}/claim`, body, options);
  return response.data;
}

/**
 * Routes an emergency by hand.
 *
 * For a request created with nobody to route it to, and for one that reached
 * the wrong person. Not a status change: the request is already open and its
 * clock is already running.
 */
export async function assignSos(
  client: ApiClient,
  sosId: string,
  body: { assigned_employee_id: string; note?: string | null; client_change_id?: string | null },
  options: RequestOptions = {},
): Promise<SosSummary> {
  const response = await client.post<SosSummary>(`/sos/${sosId}/assign`, body, options);
  return response.data;
}

export async function escalateSos(
  client: ApiClient,
  sosId: string,
  body: { reason?: string | null; client_change_id?: string | null } = {},
  options: RequestOptions = {},
): Promise<SosSummary> {
  const response = await client.post<SosSummary>(`/sos/${sosId}/escalate`, body, options);
  return response.data;
}

export interface UpdateSosStatusBody {
  status: SosStatus;
  note?: string | null;
  expected_version?: number | null;
  client_change_id?: string | null;
}

export async function updateSosStatus(
  client: ApiClient,
  sosId: string,
  body: UpdateSosStatusBody,
  options: RequestOptions = {},
): Promise<SosSummary> {
  const response = await client.patch<SosSummary>(`/sos/${sosId}/status`, body, options);
  return response.data;
}

export interface CloseSosBody {
  /** Required: it becomes the journal line of the closure. */
  reason: string;
  expected_version?: number | null;
}

/**
 * Closes a call with a reason (DECISIONS.md §30). Management may close any
 * call not yet closed; a technician or senior, the one they are working.
 */
export async function closeSos(
  client: ApiClient,
  sosId: string,
  body: CloseSosBody,
  options: RequestOptions = {},
): Promise<SosSummary> {
  const response = await client.post<SosSummary>(`/sos/${sosId}/close`, body, options);
  return response.data;
}

/**
 * Stamps the arrival time.
 *
 * Not a status change: `STATE_MACHINES.md` §3 has no arrived state, but
 * `technician_arrived_at` is what the three-hour commitment is measured
 * against, so it is a timestamp action of its own.
 */
export async function markSosArrived(
  client: ApiClient,
  sosId: string,
  body: { client_change_id?: string | null } = {},
  options: RequestOptions = {},
): Promise<SosSummary> {
  const response = await client.post<SosSummary>(`/sos/${sosId}/arrived`, body, options);
  return response.data;
}
