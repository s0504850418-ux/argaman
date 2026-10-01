import type {
  BusinessEventType,
  CustomerUserRole,
  EmployeeRole,
  PlanType,
  VersionStatus,
} from '@argaman/shared-types';

import type { ApiClient, RequestOptions } from './client.ts';
import type { ListResult } from './resources.ts';

/**
 * The staff-side administration surface: the inbox, search, the audit trail,
 * site notes, plans, the scheduling job, and the two kinds of person the
 * system knows about.
 *
 * These are the endpoints an office uses to run the business rather than to do
 * a job on site, which is why they are grouped together.
 */

// ---------------------------------------------------------------------------
// The in-app inbox
// ---------------------------------------------------------------------------

export interface NotificationSummary {
  id: string;
  event_type: BusinessEventType;
  related_entity_type: string;
  related_entity_id: string;
  site_id: string | null;
  title: string;
  body: string;
  read_at: string | null;
  created_at: string;
}

export interface NotificationInbox {
  items: NotificationSummary[];
  /** Counted over the whole inbox, not the page. This is the badge. */
  unread_count: number;
  next_cursor: string | null;
}

export async function listNotifications(
  client: ApiClient,
  params: {
    unread_only?: true | undefined;
    cursor?: string | null | undefined;
    limit?: number | undefined;
  } = {},
  options: RequestOptions = {},
): Promise<NotificationInbox> {
  const response = await client.get<{ items: NotificationSummary[]; unread_count: number }>(
    '/notifications',
    { ...options, query: { ...params } },
  );
  return {
    items: response.data.items,
    unread_count: response.data.unread_count,
    next_cursor: response.meta.next_cursor ?? null,
  };
}

export async function markNotificationRead(
  client: ApiClient,
  notificationId: string,
  options: RequestOptions = {},
): Promise<{ id: string; read_at: string }> {
  const response = await client.post<{ id: string; read_at: string }>(
    `/notifications/${notificationId}/read`,
    {},
    options,
  );
  return response.data;
}

/**
 * Marks several read at once: the ones chosen (`ids`), or every unread one
 * (`all_unread`). Only the caller's own; returns how many were newly marked.
 */
export async function markNotificationsRead(
  client: ApiClient,
  body: { ids: string[] } | { all_unread: true },
  options: RequestOptions = {},
): Promise<{ marked: number }> {
  const response = await client.post<{ marked: number }>('/notifications/read', body, options);
  return response.data;
}

// ---------------------------------------------------------------------------
// Global search
// ---------------------------------------------------------------------------

export interface SearchResults {
  query: string;
  customers: {
    id: string;
    name: string;
    legal_name: string | null;
    status: string;
    site_count: number;
  }[];
  sites: {
    id: string;
    name: string;
    address: string;
    status: string;
    customer_id: string;
    customer_name: string;
  }[];
  /**
   * Empty for a role that may search and may not read leads — a senior
   * technician — so a screen can render the group without branching on who is
   * signed in.
   */
  leads: {
    id: string;
    business_name: string;
    contact_name: string | null;
    phone: string | null;
    stage: string;
    source: string;
    converted_site_id: string | null;
  }[];
  tickets: {
    id: string;
    title: string;
    status: string;
    priority: string;
    site_id: string;
    site_name: string;
    created_at: string;
  }[];
  visits: {
    id: string;
    site_id: string;
    site_name: string;
    scheduled_date: string;
    scheduled_start_time: string;
    status: string;
  }[];
}

export async function search(
  client: ApiClient,
  params: { q: string; limit?: number | undefined },
  options: RequestOptions = {},
): Promise<SearchResults> {
  const response = await client.get<SearchResults>('/search', {
    ...options,
    query: { ...params },
  });
  return response.data;
}

// ---------------------------------------------------------------------------
// Internal notes
// ---------------------------------------------------------------------------

export interface InternalNote {
  id: string;
  site_id: string;
  body: string;
  created_by_employee_id: string;
  created_by_name: string;
  created_at: string;
}

export async function listInternalNotes(
  client: ApiClient,
  siteId: string,
  options: RequestOptions = {},
): Promise<InternalNote[]> {
  const response = await client.get<{ items: InternalNote[] }>(
    `/sites/${siteId}/internal-notes`,
    options,
  );
  return response.data.items;
}

export async function createInternalNote(
  client: ApiClient,
  siteId: string,
  body: { body: string; client_change_id?: string | null },
  options: RequestOptions = {},
): Promise<InternalNote> {
  const response = await client.post<InternalNote>(
    `/sites/${siteId}/internal-notes`,
    body,
    options,
  );
  return response.data;
}

// ---------------------------------------------------------------------------
// The audit trail
// ---------------------------------------------------------------------------

export interface AuditEntry {
  id: string;
  actor_type: 'employee' | 'customer_user' | null;
  actor_employee_id: string | null;
  actor_customer_user_id: string | null;
  actor_name: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  site_id: string | null;
  /** Arbitrary JSON. Any money inside is a decimal string. */
  previous_value: unknown;
  new_value: unknown;
  request_id: string | null;
  tenant_boundary_override_used: boolean;
  occurred_at: string;
}

export interface ListAuditParams {
  entity_type?: string | undefined;
  entity_id?: string | undefined;
  site_id?: string | undefined;
  action?: string | undefined;
  actor_employee_id?: string | undefined;
  /** Business dates. A day means a day in Jerusalem. */
  from?: string | undefined;
  to?: string | undefined;
  /** Only entries made with the super-admin override. Sent only when true. */
  override_used?: true | undefined;
  /** Server-side free text: actor name, the Hebrew action/entity words, ids. */
  q?: string | undefined;
  cursor?: string | null | undefined;
  limit?: number | undefined;
}

export async function listAuditLog(
  client: ApiClient,
  params: ListAuditParams = {},
  options: RequestOptions = {},
): Promise<ListResult<AuditEntry>> {
  const response = await client.get<{ items: AuditEntry[] }>('/audit-log', {
    ...options,
    query: { ...params },
  });
  return { items: response.data.items, meta: response.meta };
}

// ---------------------------------------------------------------------------
// Customer users and staff
// ---------------------------------------------------------------------------

export interface CustomerUserSummary {
  id: string;
  customer_id: string;
  customer_name: string;
  role: CustomerUserRole;
  full_name: string;
  phone: string | null;
  email: string | null;
  status: string;
  /** Empty for an account owner, whose reach is the customer itself. */
  site_ids: string[];
  created_at: string;
}

export async function listCustomerUsers(
  client: ApiClient,
  params: { customer_id?: string | undefined; site_id?: string | undefined } = {},
  options: RequestOptions = {},
): Promise<CustomerUserSummary[]> {
  const response = await client.get<{ items: CustomerUserSummary[] }>('/customer-users', {
    ...options,
    query: { ...params },
  });
  return response.data.items;
}

export interface UpdateCustomerUserBody {
  /** Argaman only. An account owner cannot disable a colleague. */
  status?: 'active' | 'disabled' | null;
  /** The complete list, not an addition. */
  site_ids?: string[] | null;
}

export async function updateCustomerUser(
  client: ApiClient,
  customerUserId: string,
  body: UpdateCustomerUserBody,
  options: RequestOptions = {},
): Promise<CustomerUserSummary> {
  const response = await client.patch<CustomerUserSummary>(
    `/customer-users/${customerUserId}`,
    body,
    options,
  );
  return response.data;
}

export interface EmployeeRecord {
  id: string;
  full_name: string;
  role: string;
  status: string;
  phone: string | null;
  territory: string | null;
  tenant_boundary_override_enabled: boolean;
  /**
   * Present when the status changed (added 2026-09-29): the future visits a
   * disablement returned to "ממתין לשיבוץ", and those a re-enable gave back
   * at the sites where the employee is the regular technician.
   */
  visits_unassigned?: number;
  visits_assigned?: number;
}

export interface UpdateEmployeeBody {
  role?: EmployeeRole | null;
  status?: 'active' | 'disabled' | null;
  /** Doc 2 §19.18: off by default, management only, every change logged. */
  tenant_boundary_override_enabled?: boolean | null;
  /**
   * The employee card's "עריכה" (added 2026-09-29): absent leaves a field as
   * it is; null clears the telephone or the service area. These three may be
   * corrected on one's own record; role and status may not.
   */
  full_name?: string | null;
  phone?: string | null;
  /** The service area ("אזור שירות"). */
  territory?: string | null;
  /** Why the status changed — both screens require it for a disablement. */
  status_reason?: string | null;
}

export async function updateEmployee(
  client: ApiClient,
  employeeId: string,
  body: UpdateEmployeeBody,
  options: RequestOptions = {},
): Promise<EmployeeRecord> {
  const response = await client.patch<EmployeeRecord>(`/employees/${employeeId}`, body, options);
  return response.data;
}

// ---------------------------------------------------------------------------
// Plans and the scheduling job
// ---------------------------------------------------------------------------

export interface SitePlan {
  id: string;
  site_id: string;
  based_on_template_id: string | null;
  plan_type: PlanType;
  visits_per_month: number;
  /** Decimal strings, never numbers. */
  hours_per_visit: string;
  monthly_price: string;
  /**
   * What an emergency call-out costs per hour under this package.
   *
   * Null on a package whose emergency terms nobody has set. The billing run
   * reports such a call-out rather than pricing it.
   */
  sos_hourly_rate: string | null;
  min_visits_guaranteed: number | null;
  discount_notes: string | null;
  /**
   * Business dates: in effect from `valid_from` (inclusive) to `valid_to`
   * (exclusive). `valid_to` is null on the latest version, which is
   * open-ended — and which starts in the future while a change is on notice,
   * so it is not "the version in force". Read `status` for that.
   */
  valid_from: string;
  valid_to: string | null;
  change_reason: string | null;
  /**
   * Where this version stands on the business date of the answer, decided by
   * the server with the one rule `valid_from <= D < valid_to` (added
   * 2026-09-27).
   */
  status: VersionStatus;
}

export interface RecurringPattern {
  id: string;
  frequency: string;
  /** 0 is Sunday. */
  day_of_week: number;
  /** `HH:MM:SS`, with no date and no timezone. */
  start_time_local: string;
  duration_minutes: number;
}

export interface SitePlanHistory {
  /** Today in Asia/Jerusalem: the date every `status` here was decided on (added 2026-09-27). */
  business_date: string;
  /** The version in effect today; null when none is (a site whose first plan starts later). */
  current: SitePlan | null;
  /** The next version to take effect after today, or null (added 2026-09-27). */
  upcoming: SitePlan | null;
  /**
   * When the billing run will next invoice this site, by the run's own
   * conditions; null says no run is in sight (round 2d part 3, item ג).
   * Optional: a server or a phone-cached payload from before the field.
   */
  next_billing_date?: string | null;
  /**
   * The unbilled first partial month of the site's first plan (finding 3ב):
   * the next charge prorates over exactly this period. Null once billed, or
   * for a plan that began on a first. Optional for an older payload.
   */
  first_prorated_period?: { start: string; end: string } | null;
  /** Every version, newest first, including the current and the upcoming one. */
  history: SitePlan[];
  /** The weekly rhythm of the current version — before a site's first starts, of the upcoming one. */
  patterns: RecurringPattern[];
}

export async function getSitePlan(
  client: ApiClient,
  siteId: string,
  options: RequestOptions = {},
): Promise<SitePlanHistory> {
  const response = await client.get<SitePlanHistory>(`/sites/${siteId}/plan`, options);
  return response.data;
}

export interface PlanChangeResult {
  plan: SitePlan;
  visits_withdrawn: number;
  visits_created: number;
}

/**
 * The weekly rhythm a plan's visits are generated from: the weekday and the
 * hour (DECISIONS.md §34 — the plan's monthly count decides how many).
 */
export interface RecurringPatternBody {
  frequency: 'weekly' | 'biweekly' | 'custom';
  /** 0 is Sunday. Argaman does not work on Friday. */
  day_of_week: number;
  /** Local time, `HH:MM`. */
  start_time_local: string;
  duration_minutes: number;
  /** What a biweekly or custom cadence counts from. */
  anchor_date: string;
  interval_days?: number | null;
}

export interface ChangePlanBody {
  /** The new schedule. Omitted keeps the current pattern (added to the type 2026-09-29). */
  pattern?: RecurringPatternBody | null;
  plan_type?: PlanType;
  based_on_template_id?: string | null;
  visits_per_month: number;
  /** Decimal strings. */
  hours_per_visit: string;
  monthly_price: string;
  /** The package emergency rate. Billed in proportion to the actual duration. */
  sos_hourly_rate?: string | null;
  min_visits_guaranteed?: number | null;
  discount_notes?: string | null;
  /** Business date the new version takes effect. */
  valid_from: string;
  change_reason?: string | null;
  client_change_id?: string | null;
}

export async function changeSitePlan(
  client: ApiClient,
  siteId: string,
  body: ChangePlanBody,
  options: RequestOptions = {},
): Promise<PlanChangeResult> {
  const response = await client.post<PlanChangeResult>(
    `/sites/${siteId}/plan/change`,
    body,
    options,
  );
  return response.data;
}

export interface FreezePlanBody {
  valid_from: string;
  /** Omit to take half the current price. */
  monthly_price?: string | null;
  min_visits_guaranteed?: number | null;
  change_reason?: string | null;
  client_change_id?: string | null;
}

export async function freezeSitePlan(
  client: ApiClient,
  siteId: string,
  body: FreezePlanBody,
  options: RequestOptions = {},
): Promise<PlanChangeResult> {
  const response = await client.post<PlanChangeResult>(
    `/sites/${siteId}/plan/freeze`,
    body,
    options,
  );
  return response.data;
}

export interface GenerationResult {
  /** Business dates: today, and six months out. */
  from: string;
  to: string;
  sites: number;
  visits_created: number;
  /** Camel-cased by the generator, unlike the rest of the API. */
  per_site: { siteId: string; sitePlanId: string; created: number; skipped: number }[];
}

/**
 * Moves the rolling six-month window along.
 *
 * Safe to run twice, which is what Doc 2 §11 asks of every scheduled job: the
 * generator is deterministic and is told which dates already exist, so a
 * second run creates nothing and reports zero.
 */
export async function generateVisits(
  client: ApiClient,
  body: { site_id?: string | null; client_change_id?: string | null } = {},
  options: RequestOptions = {},
): Promise<GenerationResult> {
  const response = await client.post<GenerationResult>('/scheduling/generate', body, options);
  return response.data;
}
