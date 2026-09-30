import type { ApiClient, RequestOptions } from './client.ts';

/**
 * The preventive-maintenance plan of a site (round 2d part 2): the rows the
 * office writes on the site card and in the setup wizard, what each visit
 * asks for, and the record of a row marked done on a visit.
 */

export interface MaintenancePlanRow {
  id: string;
  site_id: string;
  /** The checklist template behind the row, or null for a free "other" row. */
  template_id: string | null;
  equipment_label: string;
  quantity: number;
  frequency_months: number;
  anchor_date: string;
  active: boolean;
  disabled_at: string | null;
  version: number;
  created_at: string;
  /** The next anchored target after the last completion. */
  next_due: string;
  /** What the row asks for today, if anything. */
  due_now: { due_date: string; overdue: boolean } | null;
  last_completed: {
    due_date: string;
    completed_at: string;
    completed_by_name: string | null;
  } | null;
}

/** A row whose cycle reached the visit, as the visit payload carries it. */
export interface MaintenanceDueEntry {
  plan_row_id: string;
  equipment_label: string;
  quantity: number;
  frequency_months: number;
  template_id: string | null;
  due_date: string;
  overdue: boolean;
}

/** A row marked done on the visit. */
export interface MaintenanceDoneEntry {
  plan_row_id: string;
  equipment_label: string;
  quantity: number;
  due_date: string;
  completed_at: string;
  completed_by_name: string | null;
  found_defect: boolean;
  checklist_instance_id: string | null;
}

/** The completion the checklist write answered with. */
export interface MaintenanceCompletionRecord {
  id: string;
  plan_row_id: string;
  visit_id: string;
  due_date: string;
  completed_at: string;
  found_defect: boolean;
  checklist_instance_id: string | null;
}

/**
 * Every "other" label ever used on any site's plan — the reusable free types
 * of the closed list (owner decision 3), read by the wizard where the site
 * does not exist yet.
 */
export async function listMaintenanceLabels(
  client: ApiClient,
  options: RequestOptions = {},
): Promise<string[]> {
  const response = await client.get<{ items: string[] }>('/maintenance-plan/labels', options);
  return response.data.items;
}

export async function listSiteMaintenancePlan(
  client: ApiClient,
  siteId: string,
  options: RequestOptions = {},
): Promise<MaintenancePlanRow[]> {
  const response = await client.get<{ items: MaintenancePlanRow[] }>(
    `/sites/${siteId}/maintenance-plan`,
    options,
  );
  return response.data.items;
}

export interface CreateMaintenancePlanRowBody {
  template_id?: string | null;
  /** Required exactly when there is no template; ignored when there is. */
  equipment_label?: string | null;
  quantity: number;
  frequency_months: number;
  /** Absent, the server anchors the row to the site's plan start. */
  anchor_date?: string | null;
  client_change_id?: string | null;
}

export async function createMaintenancePlanRow(
  client: ApiClient,
  siteId: string,
  body: CreateMaintenancePlanRowBody,
  options: RequestOptions = {},
): Promise<MaintenancePlanRow> {
  const response = await client.post<MaintenancePlanRow>(
    `/sites/${siteId}/maintenance-plan/rows`,
    body,
    options,
  );
  return response.data;
}

export interface UpdateMaintenancePlanRowBody {
  equipment_label?: string | null;
  quantity?: number | null;
  frequency_months?: number | null;
  anchor_date?: string | null;
  /** False deactivates — removal that deletes nothing; true brings it back. */
  active?: boolean | null;
  expected_version?: number | null;
}

export async function updateMaintenancePlanRow(
  client: ApiClient,
  siteId: string,
  rowId: string,
  body: UpdateMaintenancePlanRowBody,
  options: RequestOptions = {},
): Promise<MaintenancePlanRow> {
  const response = await client.patch<MaintenancePlanRow>(
    `/sites/${siteId}/maintenance-plan/rows/${rowId}`,
    body,
    options,
  );
  return response.data;
}

/**
 * Marks an "other" row — one with no template — done on a visit: the same
 * checklist endpoint every mark rides (owner condition 2), carrying no item
 * results, answered with the completion record alone.
 */
export async function markMaintenanceRowDone(
  client: ApiClient,
  visitId: string,
  body: {
    plan_row_id: string;
    due_date: string;
    client_change_id?: string | null;
    client_timestamp?: string | null;
  },
  options: RequestOptions = {},
): Promise<MaintenanceCompletionRecord | null> {
  const response = await client.post<{
    maintenance_completion: MaintenanceCompletionRecord | null;
  }>(
    `/visits/${visitId}/checklists`,
    { template_id: null, results: {}, completed: true, ...body },
    options,
  );
  return response.data.maintenance_completion;
}
