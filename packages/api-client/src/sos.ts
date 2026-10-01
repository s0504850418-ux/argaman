import type { SosStatus, VersionStatus } from '@argaman/shared-types';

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
  /**
   * The site's address, for "ניווט" (added 2026-09-29, round 2a item 6).
   * Optional: an older server does not send it.
   */
  site_address?: string;
  /** Null at a site with no visit history: the office routes it by hand. */
  assigned_employee_id: string | null;
  /**
   * The assigned technician's name (added 2026-09-30, round 2c part ו.2, the
   * `closed_by_name` pattern), so "שויכה ל" shows a person rather than an id.
   * Optional: an older server does not send it; absent or null reads "לא שויכה".
   */
  assigned_employee_name?: string | null;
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
  /**
   * When the three hours started (DECISIONS.md §38): the opening time inside
   * the site's service window, otherwise the window's next opening.
   */
  commitment_starts_at?: string;
  /** The departure the call is billed to (DECISIONS.md §39), and who recorded it. */
  technician_departed_at?: string | null;
  departure_source?: 'technician' | 'management' | null;
  departure_recorded_by_name?: string | null;
  /** What the emergency is, from the catalog's closed list. */
  sos_trigger_reason_id?: string | null;
  sos_trigger_reason_name?: string | null;
  /**
   * Where the call stands with billing: not_applicable (not resolved) ·
   * no_arrival · awaiting_management_decision (closed with no departure) ·
   * billable · charged · waived.
   */
  /**
   * The treatment stage (finding 4, 2026-10-01): the latest record, when one
   * exists. The fact and its time for everyone; the words are staff-only.
   */
  treated_at?: string | null;
  treatment_completed?: boolean | null;
  treatment_note?: string | null;
  treatment_incomplete_reason?: string | null;
  treated_by_name?: string | null;
  billing_status?: SosBillingStatus;
  billing_waived_at?: string | null;
  /** Staff only; null for a customer. */
  billing_waive_reason?: string | null;
  /** Staff only: the call's live charge, if any. */
  charge_id?: string | null;
  /**
   * A test call, "קריאת בדיקה" (release gates item 25): every notification of
   * it went to the sink, none to a person. Optional for a server older than
   * the field, which had no test calls.
   */
  test_mode?: boolean;
  version: number;
}

export type SosBillingStatus =
  | 'not_applicable'
  | 'no_arrival'
  | 'awaiting_management_decision'
  | 'billable'
  | 'charged'
  | 'waived';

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
  /**
   * Closed with an arrival and no departure, waiting for management
   * (DECISIONS.md §39). Sent only when true.
   */
  awaiting_billing_decision?: true | undefined;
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
  /** What the emergency is, from the catalog's list. Optional. */
  sos_trigger_reason_id?: string | null;
  /**
   * Opens a test call: the whole path runs, and every notification goes to
   * the sink. Office and management only; a customer sending it is refused.
   */
  test_mode?: boolean;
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

/**
 * The technician is leaving the site (DECISIONS.md §39). Its own signature,
 * separate from closing the call: the call is billed from arrival to
 * departure. Only while the call is open.
 */
/** The treatment stage (finding 4): what was done on site, after arrival. */
export async function recordSosTreatment(
  client: ApiClient,
  sosId: string,
  body: {
    completed: boolean;
    note?: string | null;
    incomplete_reason?: string | null;
    client_change_id?: string | null;
  },
  options: RequestOptions = {},
): Promise<SosSummary> {
  const response = await client.post<SosSummary>(`/sos/${sosId}/treatment`, body, options);
  return response.data;
}

export async function markSosDeparted(
  client: ApiClient,
  sosId: string,
  body: { client_change_id?: string | null } = {},
  options: RequestOptions = {},
): Promise<SosSummary> {
  const response = await client.post<SosSummary>(`/sos/${sosId}/departed`, body, options);
  return response.data;
}

export type DecideSosBillingBody =
  | { decision: 'bill'; departed_at: string; reason: string; client_change_id?: string | null }
  | { decision: 'waive'; reason: string; client_change_id?: string | null };

export interface SosBillingDecisionResult extends SosSummary {
  issued_charge: {
    id: string;
    amount: string;
    vat_amount: string;
    replaces_charge_id: string | null;
  } | null;
  billing_problem: string | null;
}

/**
 * Management decides a call closed with an arrival and no departure: record
 * the departure that is billed (the charge is issued at once), or waive it.
 * Owner only.
 */
export async function decideSosBilling(
  client: ApiClient,
  sosId: string,
  body: DecideSosBillingBody,
  options: RequestOptions = {},
): Promise<SosBillingDecisionResult> {
  const response = await client.post<SosBillingDecisionResult>(
    `/sos/${sosId}/billing-decision`,
    body,
    options,
  );
  return response.data;
}

export interface ServiceDay {
  open: string;
  close: string;
}

/** Seven entries by weekday, 0 = Sunday; null is a closed day. */
export type ServiceSchedule = (ServiceDay | null)[];

export interface SosArrivalCommitment {
  site_id: string;
  opened_at: string;
  /** When the three hours start. */
  commitment_starts_at: string;
  /** The arrival commitment. */
  arrival_target_at: string;
  /** False when the call would wait for the site's window to open. */
  opened_inside_window: boolean;
  window: { source: 'default' | 'contract'; night_coverage: boolean; schedule: ServiceSchedule };
  /** The catalog's emergency reasons, to name the call by (optional). */
  reasons?: { id: string; name: string }[];
}

/**
 * The commitment a call opened now would get at this site — shown before the
 * call is sent (DECISIONS.md §38).
 */
export async function getSosArrivalCommitment(
  client: ApiClient,
  siteId: string,
  options: RequestOptions = {},
): Promise<SosArrivalCommitment> {
  const response = await client.get<SosArrivalCommitment>('/sos/arrival-commitment', {
    ...options,
    query: { site_id: siteId },
  });
  return response.data;
}

export interface ContractTerms {
  id: string;
  site_id: string;
  /** Null: the default window, Sunday to Thursday 07:00-21:00. */
  service_schedule: ServiceSchedule | null;
  night_coverage: boolean;
  /** Null: the plan's SOS rate applies. */
  agreed_sos_rate: string | null;
  notes: string | null;
  /** In effect from `valid_from` (inclusive) to `valid_to` (exclusive); null is open-ended. */
  valid_from: string;
  valid_to: string | null;
  change_reason: string | null;
  created_by_employee_id: string;
  created_by_name: string | null;
  created_at: string;
  /**
   * Where this version stands on the business date of the answer, decided by
   * the server with the one rule `valid_from <= D < valid_to` (added
   * 2026-09-27).
   */
  status: VersionStatus;
}

export interface SiteContractTerms {
  site_id: string;
  /** Today in Asia/Jerusalem: the date every `status` here was decided on (added 2026-09-27). */
  business_date: string;
  /** The version in effect today, or null. */
  current: ContractTerms | null;
  /** The next version to take effect after today, or null (added 2026-09-27). */
  upcoming: ContractTerms | null;
  versions: ContractTerms[];
}

/** A site's contract terms, the version in force and every version. Owner only. */
export async function getSiteContractTerms(
  client: ApiClient,
  siteId: string,
  options: RequestOptions = {},
): Promise<SiteContractTerms> {
  const response = await client.get<SiteContractTerms>(`/sites/${siteId}/contract-terms`, options);
  return response.data;
}

export interface CreateContractTermsBody {
  service_schedule: ServiceSchedule | null;
  night_coverage: boolean;
  agreed_sos_rate: string | null;
  notes?: string | null;
  valid_from: string;
  change_reason?: string | null;
}

/** A new version of a site's terms; it closes the one in force. Owner only. */
export async function createSiteContractTerms(
  client: ApiClient,
  siteId: string,
  body: CreateContractTermsBody,
  options: RequestOptions = {},
): Promise<ContractTerms> {
  const response = await client.post<ContractTerms>(
    `/sites/${siteId}/contract-terms`,
    body,
    options,
  );
  return response.data;
}

/** One delivery routed to the sink instead of a provider (release gates item 25). */
export interface NotificationSinkEntry {
  id: string;
  notification_delivery_id: string;
  event_type: string;
  related_entity_type: string;
  related_entity_id: string;
  channel: string;
  recipient_type: 'employee' | 'customer_user';
  recipient_employee_id: string | null;
  recipient_customer_user_id: string | null;
  recipient_name: string | null;
  title: string;
  body: string;
  attempt: number;
  /** Push only: how many registered devices it would have reached. */
  device_count: number;
  /** `environment`: the deployment runs in sink mode; `test_call`: a test SOS call. */
  reason: 'environment' | 'test_call';
  recorded_at: string;
}

export interface ListNotificationSinkParams {
  /** One record: a test call, a ticket. */
  related_entity_id?: string | undefined;
  reason?: 'environment' | 'test_call' | undefined;
  cursor?: string | null | undefined;
  limit?: number | undefined;
}

/** What would have been sent, newest first. Owner only. */
export async function listNotificationSink(
  client: ApiClient,
  params: ListNotificationSinkParams = {},
  options: RequestOptions = {},
): Promise<ListResult<NotificationSinkEntry>> {
  const response = await client.get<{ items: NotificationSinkEntry[] }>('/notification-sink', {
    ...options,
    query: { ...params },
  });
  return { items: response.data.items, meta: response.meta };
}
