import type { ApiClient, RequestOptions } from './client.ts';

/**
 * The maintenance catalog (DECISIONS.md §36): tiers A/B/C, the work each one
 * includes, fixed-price surcharges and the reasons an emergency call is opened.
 *
 * Read by every member of staff — a technician sees what a tier includes — and
 * edited by management alone. Management also receives retired rows, so they
 * can be restored; everybody else gets only what is offered.
 *
 * Nothing is charged from it yet.
 */

export interface MaintenanceItem {
  id: string;
  tier_id: string;
  name: string;
  /** A limit stated with the item: "עד 2 מ"ר". */
  limit_note: string | null;
  sort_order: number;
  is_active: boolean;
}

export interface MaintenanceTier {
  id: string;
  /** א, ב or ג. */
  code: string;
  name: string;
  /** How many different items one use covers; null when not limited. */
  max_items: number | null;
  /** How many repairs of each item; null when not limited separately. */
  max_repairs_per_item: number | null;
  /** The tier's hour as an estimate for planning and pre-approval, e.g. `1.00`; the actual time is what leaves the quota (DECISIONS.md §40). */
  quota_hours: string;
  sort_order: number;
  is_active: boolean;
  items: MaintenanceItem[];
}

export interface MaintenanceSurcharge {
  id: string;
  name: string;
  /** Before VAT. */
  amount: string;
  sort_order: number;
  is_active: boolean;
}

export interface SosTriggerReason {
  id: string;
  name: string;
  sort_order: number;
  is_active: boolean;
}

export interface MaintenanceCatalog {
  tiers: MaintenanceTier[];
  surcharges: MaintenanceSurcharge[];
  sos_reasons: SosTriggerReason[];
}

export async function getMaintenanceCatalog(
  client: ApiClient,
  options: RequestOptions = {},
): Promise<MaintenanceCatalog> {
  const response = await client.get<MaintenanceCatalog>('/maintenance-catalog', options);
  return response.data;
}

export interface UpdateMaintenanceTierBody {
  name?: string | null;
  /** Omit to leave alone; null removes the limit. */
  max_items?: number | null;
  /** Omit to leave alone; null removes the limit. */
  max_repairs_per_item?: number | null;
  quota_hours?: string | null;
  is_active?: boolean | null;
}

export async function updateMaintenanceTier(
  client: ApiClient,
  tierId: string,
  body: UpdateMaintenanceTierBody,
  options: RequestOptions = {},
): Promise<Omit<MaintenanceTier, 'items'>> {
  const response = await client.patch<Omit<MaintenanceTier, 'items'>>(
    `/maintenance-catalog/tiers/${tierId}`,
    body,
    options,
  );
  return response.data;
}

export interface CreateMaintenanceItemBody {
  tier_id: string;
  name: string;
  limit_note?: string | null;
  sort_order?: number | null;
}

export async function createMaintenanceItem(
  client: ApiClient,
  body: CreateMaintenanceItemBody,
  options: RequestOptions = {},
): Promise<MaintenanceItem> {
  const response = await client.post<MaintenanceItem>('/maintenance-catalog/items', body, options);
  return response.data;
}

export interface UpdateMaintenanceItemBody {
  tier_id?: string | null;
  name?: string | null;
  /** Omit to leave alone; null or empty clears it. */
  limit_note?: string | null;
  sort_order?: number | null;
  is_active?: boolean | null;
}

export async function updateMaintenanceItem(
  client: ApiClient,
  itemId: string,
  body: UpdateMaintenanceItemBody,
  options: RequestOptions = {},
): Promise<MaintenanceItem> {
  const response = await client.patch<MaintenanceItem>(
    `/maintenance-catalog/items/${itemId}`,
    body,
    options,
  );
  return response.data;
}

export interface CreateMaintenanceSurchargeBody {
  name: string;
  /** Before VAT. */
  amount: string;
  sort_order?: number | null;
}

export async function createMaintenanceSurcharge(
  client: ApiClient,
  body: CreateMaintenanceSurchargeBody,
  options: RequestOptions = {},
): Promise<MaintenanceSurcharge> {
  const response = await client.post<MaintenanceSurcharge>(
    '/maintenance-catalog/surcharges',
    body,
    options,
  );
  return response.data;
}

export interface UpdateMaintenanceSurchargeBody {
  name?: string | null;
  amount?: string | null;
  sort_order?: number | null;
  is_active?: boolean | null;
}

export async function updateMaintenanceSurcharge(
  client: ApiClient,
  surchargeId: string,
  body: UpdateMaintenanceSurchargeBody,
  options: RequestOptions = {},
): Promise<MaintenanceSurcharge> {
  const response = await client.patch<MaintenanceSurcharge>(
    `/maintenance-catalog/surcharges/${surchargeId}`,
    body,
    options,
  );
  return response.data;
}

export interface CreateSosTriggerReasonBody {
  name: string;
  sort_order?: number | null;
}

export async function createSosTriggerReason(
  client: ApiClient,
  body: CreateSosTriggerReasonBody,
  options: RequestOptions = {},
): Promise<SosTriggerReason> {
  const response = await client.post<SosTriggerReason>(
    '/maintenance-catalog/sos-reasons',
    body,
    options,
  );
  return response.data;
}

export interface UpdateSosTriggerReasonBody {
  name?: string | null;
  sort_order?: number | null;
  is_active?: boolean | null;
}

export async function updateSosTriggerReason(
  client: ApiClient,
  reasonId: string,
  body: UpdateSosTriggerReasonBody,
  options: RequestOptions = {},
): Promise<SosTriggerReason> {
  const response = await client.patch<SosTriggerReason>(
    `/maintenance-catalog/sos-reasons/${reasonId}`,
    body,
    options,
  );
  return response.data;
}
