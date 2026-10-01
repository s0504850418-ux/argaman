import type {
  DevicePlatform,
  LeadActivityType,
  LeadCallOutcome,
  LeadSource,
  LeadStage,
} from '@argaman/shared-types';

import type { SitePlan } from './admin.ts';
import type { ApiClient, RequestOptions } from './client.ts';
import type { InitialPlanBody, ListResult, MaintenanceRowBody } from './resources.ts';

/**
 * CRM leads, the push registry, and the identity operations.
 *
 * Grouped because all three arrived with the same pass and all three are
 * staff-facing or device-facing rather than customer-facing. Nothing here
 * carries a password or a provider credential, in either direction.
 */

export type FollowUpBucket = 'none' | 'overdue' | 'today' | 'scheduled';

export interface LeadSummary {
  id: string;
  business_name: string;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  service_area: string | null;
  source: LeadSource;
  notes: string | null;
  assigned_employee_id: string | null;
  assigned_employee_name: string | null;
  stage: LeadStage;
  next_follow_up_at: string | null;
  /** Computed server-side, so every screen agrees about what "overdue" means. */
  follow_up_bucket: FollowUpBucket;
  lost_reason: string | null;
  won_at: string | null;
  lost_at: string | null;
  converted_customer_id: string | null;
  converted_site_id: string | null;
  converted_at: string | null;
  created_by_employee_id: string;
  created_at: string;
  updated_at: string;
  version: number;
}

export interface LeadActivity {
  id: string;
  activity_type: LeadActivityType;
  actor_employee_id: string | null;
  actor_name: string | null;
  body: string | null;
  previous_value: unknown;
  new_value: unknown;
  occurred_at: string;
}

export interface LeadQuoteLink {
  id: string;
  description: string;
  is_standard: boolean;
  outcome: string;
  agreed_price: string | null;
  site_id: string | null;
  management_approved_at: string | null;
  created_at: string;
}

export interface LeadDetail extends LeadSummary {
  activities: LeadActivity[];
  quotes: LeadQuoteLink[];
}

export interface ListLeadsParams {
  stage?: LeadStage | undefined;
  source?: LeadSource | undefined;
  assigned_employee_id?: string | undefined;
  /** Sent only when true, like every other boolean on this API. */
  unassigned?: true | undefined;
  open_only?: true | undefined;
  follow_up?: 'today' | 'overdue' | 'scheduled' | undefined;
  q?: string | undefined;
  cursor?: string | null | undefined;
  limit?: number | undefined;
}

export async function listLeads(
  client: ApiClient,
  params: ListLeadsParams = {},
  options: RequestOptions = {},
): Promise<ListResult<LeadSummary>> {
  const response = await client.get<{ items: LeadSummary[] }>('/leads', {
    ...options,
    query: { ...params },
  });
  return { items: response.data.items, meta: response.meta };
}

export async function getLead(
  client: ApiClient,
  leadId: string,
  options: RequestOptions = {},
): Promise<LeadDetail> {
  const response = await client.get<LeadDetail>(`/leads/${leadId}`, options);
  return response.data;
}

export interface CreateLeadBody {
  business_name: string;
  contact_name?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  service_area?: string | null;
  source?: LeadSource;
  notes?: string | null;
  assigned_employee_id?: string | null;
  next_follow_up_at?: string | null;
  client_change_id?: string | null;
}

export async function createLead(
  client: ApiClient,
  body: CreateLeadBody,
  options: RequestOptions = {},
): Promise<LeadSummary> {
  const response = await client.post<LeadSummary>('/leads', body, options);
  return response.data;
}

/**
 * The editable details, all of them.
 *
 * A replace rather than a patch: an omitted optional field is cleared, because
 * that is what an edit form actually submits. `expected_version` is what makes
 * it safe.
 */
export interface UpdateLeadBody {
  business_name: string;
  contact_name?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  service_area?: string | null;
  source: LeadSource;
  notes?: string | null;
  expected_version?: number | null;
}

export async function updateLead(
  client: ApiClient,
  leadId: string,
  body: UpdateLeadBody,
  options: RequestOptions = {},
): Promise<LeadSummary> {
  const response = await client.patch<LeadSummary>(`/leads/${leadId}`, body, options);
  return response.data;
}

export interface ChangeLeadStageBody {
  stage: LeadStage;
  /** Required when moving to `lost`. */
  lost_reason?: string | null;
  note?: string | null;
  expected_version?: number | null;
  client_change_id?: string | null;
}

export async function changeLeadStage(
  client: ApiClient,
  leadId: string,
  body: ChangeLeadStageBody,
  options: RequestOptions = {},
): Promise<LeadSummary> {
  const response = await client.post<LeadSummary>(`/leads/${leadId}/stage`, body, options);
  return response.data;
}

export async function assignLead(
  client: ApiClient,
  leadId: string,
  body: { assigned_employee_id: string | null; note?: string | null },
  options: RequestOptions = {},
): Promise<LeadSummary> {
  const response = await client.post<LeadSummary>(`/leads/${leadId}/assign`, body, options);
  return response.data;
}

/** `at: null` completes the follow-up; any other value schedules or moves it. */
export async function scheduleLeadFollowUp(
  client: ApiClient,
  leadId: string,
  body: { at: string | null; note?: string | null },
  options: RequestOptions = {},
): Promise<LeadSummary> {
  const response = await client.post<LeadSummary>(`/leads/${leadId}/follow-up`, body, options);
  return response.data;
}

export async function addLeadNote(
  client: ApiClient,
  leadId: string,
  body: { body: string },
  options: RequestOptions = {},
): Promise<{ lead_id: string }> {
  const response = await client.post<{ lead_id: string }>(`/leads/${leadId}/notes`, body, options);
  return response.data;
}

/**
 * "תיעוד שיחה": how a call to the lead went, with an optional note. The time
 * is the server's; nothing is dialled by the system (2026-09-24).
 */
export async function logLeadCall(
  client: ApiClient,
  leadId: string,
  body: { outcome: LeadCallOutcome; note?: string | null },
  options: RequestOptions = {},
): Promise<{ lead_id: string; outcome: LeadCallOutcome }> {
  const response = await client.post<{ lead_id: string; outcome: LeadCallOutcome }>(
    `/leads/${leadId}/calls`,
    body,
    options,
  );
  return response.data;
}

/**
 * The set-up wizard's finish for a won lead (round 2b, DECISIONS.md §5 and
 * §26 amended 2026-09-29): the same set-up `POST /sites` takes — the site
 * with its branch contact, the regular technician, and a **required** first
 * plan — plus the lead's contact e-mail, echoed for the invitation screen.
 */
export interface ConvertLeadBody {
  customer_id?: string | null;
  customer_name?: string | null;
  legal_name?: string | null;
  /** The business owner, stored on a NEW customer (finding 1, 2026-10-01). */
  owner_contact_name?: string | null;
  owner_contact_phone?: string | null;
  site_name?: string | null;
  site_address: string;
  service_area?: string | null;
  contact_name?: string | null;
  contact_phone?: string | null;
  contact_email?: string | null;
  default_technician_id?: string | null;
  /** The site's first plan, created in the conversion's one transaction. */
  plan: InitialPlanBody;
  /**
   * The wizard's optional preventive-maintenance rows (round 2d part 2),
   * created in the conversion's transaction when filled.
   */
  maintenance_rows?: MaintenanceRowBody[] | null;
  client_change_id?: string | null;
}

export interface ConvertLeadResult {
  lead: LeadSummary;
  customer_id: string | null;
  site_id: string | null;
  created_customer: boolean;
  created_site: boolean;
  linked_quotes: number;
  already_converted: boolean;
  /** Absent when the lead was already converted. */
  plan?: SitePlan | null;
  visits_created?: number;
  contact?: { full_name: string | null; phone: string | null; email: string | null };
}

export async function convertLead(
  client: ApiClient,
  leadId: string,
  body: ConvertLeadBody,
  options: RequestOptions = {},
): Promise<ConvertLeadResult> {
  const response = await client.post<ConvertLeadResult>(`/leads/${leadId}/convert`, body, options);
  return response.data;
}

export async function deleteLead(
  client: ApiClient,
  leadId: string,
  options: RequestOptions = {},
): Promise<{ id: string; deleted: boolean }> {
  const response = await client.delete<{ id: string; deleted: boolean }>(
    `/leads/${leadId}`,
    options,
  );
  return response.data;
}

export interface CrmDashboard {
  as_of: string;
  business_date: string;
  new_leads_last_30_days: number;
  open_leads: number;
  unassigned: number;
  won: number;
  lost: number;
  converted: number;
  follow_ups_due_today: number;
  follow_ups_overdue: number;
  open_without_follow_up: number;
  by_stage: { stage: LeadStage; count: number }[];
}

export async function getCrmDashboard(
  client: ApiClient,
  options: RequestOptions = {},
): Promise<CrmDashboard> {
  const response = await client.get<CrmDashboard>('/crm/dashboard', options);
  return response.data;
}

// ---------------------------------------------------------------------------
// The temporary-CRM import. docs/TEMP_CRM_IMPORT_CONTRACT.md
// ---------------------------------------------------------------------------

export interface LeadImportRowError {
  /** 1-based, header included, as a spreadsheet shows it. */
  row: number;
  column: string;
  code: string;
  message: string;
}

export interface LeadImportRowResult {
  file: 'leads' | 'activities';
  row: number;
  external_id: string | null;
  action: 'create' | 'update' | 'skip' | 'error';
  errors: LeadImportRowError[];
}

export interface LeadImportSummary {
  leads: {
    total: number;
    valid: number;
    invalid: number;
    would_create: number;
    would_update: number;
    would_skip: number;
  };
  activities: {
    total: number;
    valid: number;
    invalid: number;
    would_create: number;
    would_skip: number;
  };
  /** Every address that mapped to nobody or to two people. */
  unmapped_owners: string[];
  can_import: boolean;
  /** Present once the run has been confirmed. */
  applied?: { leads_created: number; leads_updated: number; activities_created: number };
}

export interface LeadImportRun {
  id: string;
  status: 'previewed' | 'failed' | 'imported';
  external_source: string;
  leads_file_name: string | null;
  activities_file_name: string | null;
  run_by_employee_id: string;
  summary: LeadImportSummary;
  created_at: string;
  imported_at: string | null;
  /**
   * The same files were imported before (DECISIONS.md §40): a warning, and
   * the confirmation must say `confirm_duplicate: true`. Optional for an
   * older server.
   */
  duplicate_of?: { id: string; imported_at: string; imported_by_name: string | null } | null;
  /** "הקובץ נראה זהה לייבוא מ-<תאריך> על ידי <שם>." */
  duplicate_warning?: string | null;
  duplicate_confirmed_at?: string | null;
  duplicate_confirmed_by_name?: string | null;
}

export interface LeadImportRunDetail extends LeadImportRun {
  results: LeadImportRowResult[];
}

export interface PreviewLeadImportBody {
  external_source: string;
  leads_file_name?: string | null;
  activities_file_name?: string | null;
  leads_csv: string;
  activities_csv?: string | null;
  client_change_id?: string | null;
}

/** The dry run. Records the run with its files; writes no lead. */
export async function previewLeadImport(
  client: ApiClient,
  body: PreviewLeadImportBody,
  options: RequestOptions = {},
): Promise<LeadImportRunDetail> {
  const response = await client.post<LeadImportRunDetail>('/lead-imports', body, options);
  return response.data;
}

/** Imports the files stored on a previewed run, all or nothing. */
export async function confirmLeadImport(
  client: ApiClient,
  runId: string,
  body: {
    expected_lead_rows: number;
    confirm_duplicate?: boolean | null;
    client_change_id?: string | null;
  },
  options: RequestOptions = {},
): Promise<LeadImportRun> {
  const response = await client.post<LeadImportRun>(
    `/lead-imports/${runId}/confirm`,
    body,
    options,
  );
  return response.data;
}

export async function listLeadImports(
  client: ApiClient,
  params: {
    status?: string | undefined;
    cursor?: string | null | undefined;
    limit?: number | undefined;
  } = {},
  options: RequestOptions = {},
): Promise<ListResult<LeadImportRun>> {
  const response = await client.get<{ items: LeadImportRun[] }>('/lead-imports', {
    ...options,
    query: { ...params },
  });
  return { items: response.data.items, meta: response.meta };
}

export async function getLeadImport(
  client: ApiClient,
  runId: string,
  options: RequestOptions = {},
): Promise<LeadImportRunDetail> {
  const response = await client.get<LeadImportRunDetail>(`/lead-imports/${runId}`, options);
  return response.data;
}

// ---------------------------------------------------------------------------
// Push device registry
// ---------------------------------------------------------------------------

export interface DeviceRegistration {
  id: string;
  platform: DevicePlatform;
  device_name: string | null;
  app_version: string | null;
  last_seen_at: string;
  created_at: string;
}

export async function listDeviceTokens(
  client: ApiClient,
  options: RequestOptions = {},
): Promise<ListResult<DeviceRegistration>> {
  const response = await client.get<{ items: DeviceRegistration[] }>('/device-tokens', options);
  return { items: response.data.items, meta: response.meta };
}

/**
 * Registers this device, or refreshes the registration it already had.
 *
 * The owner is always the caller — there is no parameter for anybody else, at
 * any role, on either side of the matrix.
 */
export async function registerDeviceToken(
  client: ApiClient,
  body: {
    token: string;
    platform: DevicePlatform;
    device_name?: string | null;
    app_version?: string | null;
  },
  options: RequestOptions = {},
): Promise<{ id: string; platform: DevicePlatform }> {
  const response = await client.post<{ id: string; platform: DevicePlatform }>(
    '/device-tokens',
    body,
    options,
  );
  return response.data;
}

export async function revokeDeviceToken(
  client: ApiClient,
  body: { token: string },
  options: RequestOptions = {},
): Promise<{ revoked: boolean }> {
  const response = await client.post<{ revoked: boolean }>('/device-tokens/revoke', body, options);
  return response.data;
}

// ---------------------------------------------------------------------------
// Identity operations
// ---------------------------------------------------------------------------

export interface InviteEmployeeBody {
  email: string;
  full_name: string;
  role: 'owner_admin' | 'senior_technician' | 'office_staff' | 'technician';
  phone?: string | null;
  territory?: string | null;
  /**
   * "סיסמה ראשונית" (DECISIONS.md §8, owner_admin only): no e-mail is sent;
   * the server generates a password and answers it once in
   * `initial_password`. The `email` is then the username
   * `<first-name>@argaman-business.co.il` — an identifier, not a mailbox.
   */
  initial_password?: true;
}

export interface InviteEmployeeResult {
  employee_id: string;
  invited: boolean;
  already_existed: boolean;
  /**
   * Present exactly once, on the first answer of an `initial_password`
   * invitation. Never stored anywhere, never replayed: show it now or it is
   * gone (DECISIONS.md §8).
   */
  initial_password?: string;
  must_change_password?: boolean;
}

export async function inviteEmployee(
  client: ApiClient,
  body: InviteEmployeeBody,
  options: RequestOptions = {},
): Promise<InviteEmployeeResult> {
  const response = await client.post<InviteEmployeeResult>('/employees/invite', body, options);
  return response.data;
}

export interface InviteCustomerUserBody {
  customer_id: string;
  email: string;
  full_name: string;
  role: 'primary_account_owner' | 'site_employee';
  phone?: string | null;
  site_ids?: string[];
}

export async function inviteCustomerUser(
  client: ApiClient,
  body: InviteCustomerUserBody,
  options: RequestOptions = {},
): Promise<{ customer_user_id: string; invited: boolean; already_existed: boolean }> {
  const response = await client.post<{
    customer_user_id: string;
    invited: boolean;
    already_existed: boolean;
  }>('/customer-users/invite', body, options);
  return response.data;
}

/** The address comes from the record. There is nothing to send but the id. */
export async function sendEmployeePasswordReset(
  client: ApiClient,
  employeeId: string,
  options: RequestOptions = {},
): Promise<{ sent: boolean }> {
  const response = await client.post<{ sent: boolean }>(
    `/employees/${employeeId}/password-reset`,
    {},
    options,
  );
  return response.data;
}

/**
 * The same endpoint in its management mode (DECISIONS.md §8, owner_admin
 * only): instead of a link, the server sets a generated password on the
 * account, marks it `must_change_password`, and answers the password exactly
 * once in `initial_password` — absent on an idempotent replay, because it is
 * stored nowhere to replay from.
 */
export async function resetEmployeeInitialPassword(
  client: ApiClient,
  employeeId: string,
  options: RequestOptions = {},
): Promise<{ employee_id: string; initial_password?: string; must_change_password: boolean }> {
  const response = await client.post<{
    employee_id: string;
    initial_password?: string;
    must_change_password: boolean;
  }>(`/employees/${employeeId}/password-reset`, { mode: 'initial_password' }, options);
  return response.data;
}

export async function sendCustomerUserPasswordReset(
  client: ApiClient,
  customerUserId: string,
  options: RequestOptions = {},
): Promise<{ sent: boolean }> {
  const response = await client.post<{ sent: boolean }>(
    `/customer-users/${customerUserId}/password-reset`,
    {},
    options,
  );
  return response.data;
}
