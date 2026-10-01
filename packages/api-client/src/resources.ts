import type {
  CustomerUserRole,
  EmployeeRole,
  ResponseMeta,
  TicketPriority,
  TicketStatus,
  VersionStatus,
  VisitStatus,
} from '@argaman/shared-types';

import type { RecurringPatternBody, SitePlan } from './admin.ts';
import type { ApiClient, RequestOptions } from './client.ts';
import type { MeMfa } from './mfa.ts';

/**
 * The resource shapes the API returns, and thin wrappers per endpoint.
 *
 * These mirror what the handlers serialise. They are written out rather than
 * inferred so a change to a response shape is a compile error in every app
 * that reads it, instead of an undefined at runtime in one of them.
 */

export interface TicketSummary {
  id: string;
  site_id: string;
  visit_id: string | null;
  title: string;
  description: string | null;
  status: TicketStatus;
  priority: TicketPriority;
  version: number;
  incomplete_reason: string | null;
  /** The date and time of the visit this ticket sits on, when it has one. */
  visit_scheduled_date: string | null;
  visit_scheduled_start_time: string | null;
  created_at: string;
  /**
   * The employee who opened the ticket, when one did (round 2c part ד):
   * an item the technician added in the field is recognised by it. Optional —
   * the serialisation lands in a parallel wave, and an older server or a copy
   * cached before then simply does not carry it.
   */
  created_by_employee_id?: string | null;
  /**
   * The earlier visit an unfinished item was carried over from (round 2c part
   * ד, server wave): present → the row shows "הועבר מביקור קודם". Optional and
   * additive for the same reason.
   */
  carried_from_visit_id?: string | null;
  /**
   * The catalog tier the work is planned against (DECISIONS.md §40) — an
   * estimate. Optional for a server older than the field.
   */
  maintenance_tier?: {
    id: string;
    code: string | null;
    name: string | null;
    quota_hours: string | null;
  } | null;
  /** The time the work actually took, in-progress to done, once known. */
  actual_minutes?: number | null;
  /** Staff only: how far the actual time is from the tier's hour, and whether it is flagged. */
  tier_gap_percent?: number | null;
  tier_gap_flagged?: boolean;
  /**
   * On a single ticket, for those who read the plan: whether the tier's hour
   * fits in the quota left, and whether the work needs an approval first.
   */
  quota?: TicketQuotaFit | null;
}

export interface TicketQuotaFit {
  period_start: string;
  estimate_minutes: number;
  remaining_minutes: number | null;
  fits: boolean;
  approved_overage: boolean;
  approval_required: boolean;
}

export interface VisitSummary {
  id: string;
  site_id: string;
  site_name: string;
  site_address: string;
  scheduled_date: string;
  scheduled_start_time: string;
  planned_duration_minutes: number;
  status: VisitStatus;
  version: number;
  actual_start_at: string | null;
  actual_end_at: string | null;
  /**
   * The customer's latest answer to the visit — "אישור" or "שינוי מועד" —
   * or null when nobody answered (round 2a item 8, 2026-09-29). Optional for
   * a server older than the field.
   */
  customer_response?: VisitCustomerResponse | null;
}

export interface VisitCustomerResponse {
  action: 'confirm' | 'request_change';
  /** `YYYY-MM-DD`, on a change request that named a date. */
  requested_date: string | null;
  note: string | null;
  responded_at: string;
  responded_by_name: string;
  /**
   * The office's "טופל" mark written after this answer, or null while the
   * request waits (round 2b item 8, 2026-09-29). Optional for a server older
   * than the field.
   */
  resolution?: VisitChangeRequestResolution | null;
}

/** Who marked the change request handled, when, and the note the customer is shown. */
export interface VisitChangeRequestResolution {
  resolved_at: string;
  resolved_by_name: string;
  note: string | null;
}

export interface EmployeeSummary {
  id: string;
  full_name: string;
  role: string;
  /** `active` or `disabled` — which list the row came from (added 2026-09-29). */
  status?: string;
  phone: string | null;
  territory: string | null;
}

/**
 * One row of the team directory (owner instruction, 2026-09-28, item 12ב):
 * name, role and telephone — no email, no territory. The employee id joined
 * the row 2026-09-29 (round 2b item 7) so the SOS pass-on picker can act on
 * a colleague; it is optional because a copy cached on a phone before then
 * has none.
 */
export interface TeamDirectoryEntry {
  id?: string;
  name: string;
  role: string;
  phone: string | null;
}

export interface TicketAttachmentSummary {
  id: string;
  storage_key: string;
  file_type: string;
  file_size_bytes: number;
  tag: string;
  upload_status: string;
  created_at: string;
}

export interface ListResult<T> {
  items: T[];
  meta: ResponseMeta;
}

/**
 * The signed-in identity, as the server resolved it.
 *
 * A Supabase JWT says which auth identity is calling and nothing else, so this
 * is how an app learns whether it is holding a technician or a customer, and
 * which sites that identity may reach.
 */
interface ActorCommon {
  id: string;
  full_name: string;
  /** The tenant scope the server resolved: every site, or a named list. */
  all_sites: boolean;
  site_ids: string[];
}

export interface CurrentEmployee extends ActorCommon {
  actor_type: 'employee';
  role: EmployeeRole;
  customer_id: null;
  customer_name: null;
  /** The "הצג נתוני הדגמה" switch (DECISIONS.md §42). Optional for an older server. */
  show_demo_data?: boolean;
  /**
   * True while the account still holds a management-issued initial password
   * (DECISIONS.md §8): the client must open nothing but the
   * choose-a-new-password screen. Optional for an older server.
   */
  must_change_password?: boolean;
  /** The second factor (Doc 2 §19.2). Optional for an older server. */
  mfa?: MeMfa;
}

export interface CurrentCustomerUser extends ActorCommon {
  actor_type: 'customer_user';
  role: CustomerUserRole;
  customer_id: string;
  customer_name: string | null;
  /** Never applies to a customer. Optional for an older server. */
  mfa?: MeMfa;
}

/**
 * A union rather than one shape with a widened `role`.
 *
 * An identity is staff or a customer, never both — the schema enforces it and
 * the server resolves it that way — so the type says so too. Otherwise every
 * screen that needs an employee role has to widen or assert one, and an
 * assertion is exactly how a customer role reaches a staff-only code path.
 */
export type CurrentActor = CurrentEmployee | CurrentCustomerUser;

/** Turns the "הצג נתוני הדגמה" switch on or off for the signed-in employee. */
export async function setShowDemoData(
  client: ApiClient,
  show: boolean,
  options: RequestOptions = {},
): Promise<{ show_demo_data: boolean }> {
  const response = await client.patch<{ show_demo_data: boolean }>(
    '/me/preferences',
    { show_demo_data: show },
    options,
  );
  return response.data;
}

/**
 * Tells the server the signed-in employee has just chosen a new password with
 * their own Supabase session, which clears `must_change_password`
 * (DECISIONS.md §8). Called right after `auth.updateUser({ password })`
 * succeeded on the forced first-sign-in screen; no password travels here.
 */
export async function confirmPasswordChanged(
  client: ApiClient,
  options: RequestOptions = {},
): Promise<{ must_change_password: boolean }> {
  const response = await client.patch<{ must_change_password: boolean }>(
    '/me/preferences',
    { password_was_changed: true },
    options,
  );
  return response.data;
}

export async function getMe(
  client: ApiClient,
  options: RequestOptions = {},
): Promise<CurrentActor> {
  const response = await client.get<CurrentActor>('/me', options);
  return response.data;
}

export interface SiteSummary {
  id: string;
  customer_id: string;
  customer_name: string;
  name: string;
  address: string;
  service_area: string | null;
  status: string;
  /** The branch's contact person and telephone (added 2026-09-29). */
  contact_name?: string | null;
  contact_phone?: string | null;
  /**
   * The business owner (finding 1, 2026-10-01): the fallback contact when
   * the branch has none of its own, shown labelled "בעל העסק".
   */
  owner_contact_name?: string | null;
  owner_contact_phone?: string | null;
  /** An open emergency at the site (finding 8, 2026-10-01): the red dot. */
  has_open_sos?: boolean;
  /**
   * "טכנאי קבוע" (added 2026-09-29): who the site's rolling visits go to.
   * Staff only — a customer's answer does not carry these three.
   */
  default_technician_id?: string | null;
  default_technician_name?: string | null;
  /** False when the regular technician has since been disabled. */
  default_technician_active?: boolean;
  /**
   * Present only when the list was filtered by `plan_template_id` (round 2c,
   * the routes screen), display-only: whether the plan in force still equals
   * the template's current terms (visits, hours, price, SOS rate). Null for
   * the `custom` filter, where there is nothing to compare with.
   */
  plan_matches_template?: boolean | null;
}

export interface ListSitesParams {
  customer_id?: string | undefined;
  status?: string | undefined;
  /**
   * Staff only (round 2c, the routes screen): a plan template's id — sites
   * whose plan in force today was made from it — or the literal `custom` for
   * sites whose plan in force names no template. Each row then carries
   * `plan_matches_template`.
   */
  plan_template_id?: string | undefined;
  cursor?: string | null | undefined;
  limit?: number | undefined;
}

export async function listSites(
  client: ApiClient,
  params: ListSitesParams = {},
  options: RequestOptions = {},
): Promise<ListResult<SiteSummary>> {
  const response = await client.get<{ items: SiteSummary[] }>('/sites', {
    ...options,
    query: { ...params },
  });
  return { items: response.data.items, meta: response.meta };
}

export async function getSite(
  client: ApiClient,
  siteId: string,
  options: RequestOptions = {},
): Promise<SiteSummary> {
  const response = await client.get<SiteSummary>(`/sites/${siteId}`, options);
  return response.data;
}

/**
 * Query parameters. Each accepts `undefined` explicitly, because a caller
 * building a filter object naturally sets a key it has no value for, and the
 * client drops empty values when it builds the query string anyway.
 */
export interface ListTicketsParams {
  site_id?: string | undefined;
  visit_id?: string | undefined;
  status?: TicketStatus | undefined;
  /**
   * Only tickets riding a visit this employee is assigned to (round 2d item
   * 1.2). Staff only — the server refuses it from a customer.
   */
  technician_id?: string | undefined;
  cursor?: string | null | undefined;
  limit?: number | undefined;
}

export async function listTickets(
  client: ApiClient,
  params: ListTicketsParams = {},
  options: RequestOptions = {},
): Promise<ListResult<TicketSummary>> {
  const response = await client.get<{ items: TicketSummary[] }>('/tickets', {
    ...options,
    query: { ...params },
  });
  return { items: response.data.items, meta: response.meta };
}

export async function getTicket(
  client: ApiClient,
  ticketId: string,
  options: RequestOptions = {},
): Promise<TicketSummary> {
  const response = await client.get<TicketSummary>(`/tickets/${ticketId}`, options);
  return response.data;
}

export async function listTicketAttachments(
  client: ApiClient,
  ticketId: string,
  options: RequestOptions = {},
): Promise<TicketAttachmentSummary[]> {
  const response = await client.get<{ items: TicketAttachmentSummary[] }>(
    `/tickets/${ticketId}/attachments`,
    options,
  );
  return response.data.items;
}

export interface ListVisitsParams {
  site_id?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  status?: VisitStatus | undefined;
  /**
   * Only future scheduled visits whose customer's latest answer asks to move
   * them — "בקשות לשינוי מועד" (round 2a item 8).
   */
  change_requested?: boolean | undefined;
  /**
   * Only visits this employee is actually assigned to (round 2d item 1.2).
   * Staff only — the server refuses it from a customer.
   */
  technician_id?: string | undefined;
  limit?: number | undefined;
}

export async function listVisits(
  client: ApiClient,
  params: ListVisitsParams = {},
  options: RequestOptions = {},
): Promise<ListResult<VisitSummary>> {
  const response = await client.get<{ items: VisitSummary[] }>('/visits', {
    ...options,
    query: { ...params },
  });
  return { items: response.data.items, meta: response.meta };
}

export async function listEmployees(
  client: ApiClient,
  /** `status: 'disabled'` reads the "מושבתים" list; active staff otherwise. */
  params: { role?: string | undefined; status?: 'active' | 'disabled' | undefined } = {},
  options: RequestOptions = {},
): Promise<EmployeeSummary[]> {
  const response = await client.get<{ items: EmployeeSummary[] }>('/employees', {
    ...options,
    query: { ...params },
  });
  return response.data.items;
}

/** The team directory: every staff role may read it; a customer may not. */
export async function getTeamDirectory(
  client: ApiClient,
  options: RequestOptions = {},
): Promise<TeamDirectoryEntry[]> {
  const response = await client.get<{ items: TeamDirectoryEntry[] }>('/team/directory', options);
  return response.data.items;
}

export interface AssignVisitBody {
  assignments: { employee_id: string; role_on_visit?: 'primary' | 'assisting' }[];
}

export async function assignVisit(
  client: ApiClient,
  visitId: string,
  body: AssignVisitBody,
  options: RequestOptions = {},
): Promise<{ visit_id: string; employee_ids: string[] }> {
  const response = await client.post<{ visit_id: string; employee_ids: string[] }>(
    `/visits/${visitId}/assign`,
    body,
    options,
  );
  return response.data;
}

// ---------------------------------------------------------------------------
// Customers, and writing sites (owner decision, 2026-09-23)
// ---------------------------------------------------------------------------

export interface CustomerSummary {
  id: string;
  name: string;
  legal_name: string | null;
  /** The business owner - the person deals are closed with (finding 1). */
  owner_contact_name?: string | null;
  owner_contact_phone?: string | null;
  status: string;
  notes: string | null;
  site_count: number;
  created_at: string;
  /** Set while the customer is archived (added 2026-09-29). */
  archived_at?: string | null;
  archived_reason?: string | null;
  archived_by_name?: string | null;
}

export interface CustomerSiteSummary extends SiteSummary {
  open_tickets: number;
  next_visit_date: string | null;
}

export interface CustomerDetail extends CustomerSummary {
  sites: CustomerSiteSummary[];
}

export interface ListCustomersParams {
  status?: string | undefined;
  cursor?: string | null | undefined;
  limit?: number | undefined;
}

export async function listCustomers(
  client: ApiClient,
  params: ListCustomersParams = {},
  options: RequestOptions = {},
): Promise<ListResult<CustomerSummary>> {
  const response = await client.get<{ items: CustomerSummary[] }>('/customers', {
    ...options,
    query: { ...params },
  });
  return { items: response.data.items, meta: response.meta };
}

export async function getCustomer(
  client: ApiClient,
  customerId: string,
  options: RequestOptions = {},
): Promise<CustomerDetail> {
  const response = await client.get<CustomerDetail>(`/customers/${customerId}`, options);
  return response.data;
}

export interface UpdateCustomerResult extends CustomerSummary {
  /** What an archive did (added 2026-09-29). */
  sites_cancelled?: number;
  visits_cancelled?: number;
  /** What a restore did. */
  sites_restored?: number;
  visits_created?: number;
}

export interface UpdateCustomerBody {
  name?: string | null;
  legal_name?: string | null;
  /** The business owner (finding 1, 2026-10-01); absent is unchanged. */
  owner_contact_name?: string | null;
  owner_contact_phone?: string | null;
  notes?: string | null;
  /**
   * Archive (true, with `archive_reason`) or restore (false) the customer —
   * owner only (added 2026-09-29). Nothing is deleted.
   */
  archived?: boolean;
  archive_reason?: string | null;
}

export async function updateCustomer(
  client: ApiClient,
  customerId: string,
  body: UpdateCustomerBody,
  options: RequestOptions = {},
): Promise<UpdateCustomerResult> {
  const response = await client.patch<UpdateCustomerResult>(
    `/customers/${customerId}`,
    body,
    options,
  );
  return response.data;
}

export interface CustomerPaymentTerms {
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
  valid_from: string;
  valid_to: string | null;
  change_reason: string | null;
  created_by_employee_id: string;
  created_by_name: string | null;
  created_at: string;
  /**
   * Where this version stands on the business date of the answer, decided by
   * the server with the one rule `valid_from <= D < valid_to`.
   */
  status: VersionStatus;
}

export interface CustomerPaymentTermsHistory {
  customer_id: string;
  /** Today in Asia/Jerusalem: the date every `status` here was decided on. */
  business_date: string;
  /** The version in effect today, or null. */
  current: CustomerPaymentTerms | null;
  /** The next version to take effect after today, or null. */
  upcoming: CustomerPaymentTerms | null;
  versions: CustomerPaymentTerms[];
}

/** A customer's payment terms, the version in force and every version. Owner only. */
export async function getCustomerPaymentTerms(
  client: ApiClient,
  customerId: string,
  options: RequestOptions = {},
): Promise<CustomerPaymentTermsHistory> {
  const response = await client.get<CustomerPaymentTermsHistory>(
    `/customers/${customerId}/payment-terms`,
    options,
  );
  return response.data;
}

export interface CreateCustomerPaymentTermsBody {
  billing_method: 'monthly' | 'per_charge';
  invoice_day_of_month: number | null;
  due_day_of_month: number | null;
  due_days_after_charge: number | null;
  late_fee_percent?: string | null;
  credit_limit?: string | null;
  notes?: string | null;
  valid_from: string;
  change_reason?: string | null;
}

/** A new version of a customer's payment terms; it closes the one in force. Owner only. */
export async function createCustomerPaymentTerms(
  client: ApiClient,
  customerId: string,
  body: CreateCustomerPaymentTermsBody,
  options: RequestOptions = {},
): Promise<CustomerPaymentTerms> {
  const response = await client.post<CustomerPaymentTerms>(
    `/customers/${customerId}/payment-terms`,
    body,
    options,
  );
  return response.data;
}

export interface CreateSiteBody {
  /** Reuse an existing customer, or describe a new one below. */
  customer_id?: string | null;
  customer_name?: string | null;
  legal_name?: string | null;
  /** The business owner, stored on a NEW customer (finding 1, 2026-10-01). */
  owner_contact_name?: string | null;
  owner_contact_phone?: string | null;
  /** Empty: the first branch takes the business's name (finding 1). */
  name?: string | null;
  address: string;
  service_area?: string | null;
  contact_name?: string | null;
  contact_phone?: string | null;
  default_technician_id?: string | null;
  /** The site's first plan, made in the same transaction (added 2026-09-29). */
  plan?: InitialPlanBody | null;
  /**
   * The wizard's optional preventive-maintenance rows (round 2d part 2),
   * created in the same transaction when filled.
   */
  maintenance_rows?: MaintenanceRowBody[] | null;
  client_change_id?: string | null;
}

export interface MaintenanceRowBody {
  template_id?: string | null;
  /** Required exactly when there is no template. */
  equipment_label?: string | null;
  quantity: number;
  frequency_months: number;
  /** Absent, the server anchors the row to the plan's start. */
  anchor_date?: string | null;
}

export interface InitialPlanBody {
  based_on_template_id?: string | null;
  visits_per_month: number;
  hours_per_visit: string;
  monthly_price: string;
  sos_hourly_rate?: string | null;
  discount_notes?: string | null;
  valid_from: string;
  change_reason?: string | null;
  pattern: RecurringPatternBody;
}

export interface CreatedSite extends SiteSummary {
  created_customer: boolean;
  /** Present when the request carried a first plan. */
  plan?: SitePlan;
  visits_created?: number;
}

export async function createSite(
  client: ApiClient,
  body: CreateSiteBody,
  options: RequestOptions = {},
): Promise<CreatedSite> {
  const response = await client.post<CreatedSite>('/sites', body, options);
  return response.data;
}

export interface UpdateSiteBody {
  name?: string | null;
  address?: string | null;
  service_area?: string | null;
  /** Absent is unchanged; null clears (added 2026-09-29). */
  contact_name?: string | null;
  contact_phone?: string | null;
  default_technician_id?: string | null;
}

export async function updateSite(
  client: ApiClient,
  siteId: string,
  body: UpdateSiteBody,
  options: RequestOptions = {},
): Promise<SiteSummary> {
  const response = await client.patch<SiteSummary>(`/sites/${siteId}`, body, options);
  return response.data;
}

export interface ServiceArea {
  name: string;
}

/**
 * The service areas already in use, one spelling each, in list order: the
 * choices of the "אזור שירות" list on the site and lead forms. The server
 * stores a typed area in the spelling already in use when it matches one
 * ignoring case and spacing.
 */
export async function listServiceAreas(
  client: ApiClient,
  options: RequestOptions = {},
): Promise<string[]> {
  const response = await client.get<{ items: ServiceArea[] }>('/service-areas', options);
  return response.data.items.map((area) => area.name);
}

// ---------------------------------------------------------------------------
// The caller's own profile (fix run 2026-10-01, finding 13)
// ---------------------------------------------------------------------------

export interface UpdateOwnProfileBody {
  full_name?: string | null;
  /** Absent is unchanged; null clears. */
  phone?: string | null;
}

export interface OwnProfileResult {
  full_name: string;
  phone: string | null;
}

/** The caller's own name and telephone — never anybody else's. */
export async function updateOwnProfile(
  client: ApiClient,
  body: UpdateOwnProfileBody,
  options: RequestOptions = {},
): Promise<OwnProfileResult> {
  const response = await client.patch<OwnProfileResult>('/profile', body, options);
  return response.data;
}

/** The existing reset flow pointed at oneself: a link to the caller's own address. */
export async function requestOwnPasswordReset(
  client: ApiClient,
  options: RequestOptions = {},
): Promise<{ sent: boolean }> {
  const response = await client.post<{ sent: boolean }>('/profile/password-reset', {}, options);
  return response.data;
}
