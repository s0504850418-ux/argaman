import type {
  CustomerUserRole,
  EmployeeRole,
  ResponseMeta,
  TicketPriority,
  TicketStatus,
  VisitStatus,
} from '@argaman/shared-types';

import type { ApiClient, RequestOptions } from './client.ts';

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
}

export interface EmployeeSummary {
  id: string;
  full_name: string;
  role: string;
  phone: string | null;
  territory: string | null;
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
}

export interface CurrentCustomerUser extends ActorCommon {
  actor_type: 'customer_user';
  role: CustomerUserRole;
  customer_id: string;
  customer_name: string | null;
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
}

export interface ListSitesParams {
  customer_id?: string | undefined;
  status?: string | undefined;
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
  params: { role?: string | undefined } = {},
  options: RequestOptions = {},
): Promise<EmployeeSummary[]> {
  const response = await client.get<{ items: EmployeeSummary[] }>('/employees', {
    ...options,
    query: { ...params },
  });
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
