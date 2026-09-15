import type { OfflineReconciliationStatus } from '@argaman/shared-types';

import type { ApiClient, RequestOptions } from './client.ts';
import type { ListResult } from './resources.ts';

/**
 * Unsent offline work, handed from a phone to the office (OFFLINE_SYNC_SPEC.md §7).
 *
 * The phone submits; the office lists and records what it did. Submitting
 * returns counts only — whoever is signed in on the phone never reads another
 * person's work back.
 */

export interface OfflineReconciliationItemInput {
  kind: 'change' | 'photo';
  client_change_id: string;
  entity: string;
  entity_id: string;
  /** The device's own record of the item, as it was queued. */
  payload: Record<string, unknown>;
  client_timestamp?: string | null;
  last_error?: string | null;
}

export interface SubmitOfflineReconciliationBody {
  original_auth_user_id: string;
  items: OfflineReconciliationItemInput[];
}

export interface OfflineReconciliationReceipt {
  received: number;
  /** Items this queue already had from an earlier attempt. Not a second copy. */
  already_received: number;
}

export async function submitOfflineReconciliation(
  client: ApiClient,
  body: SubmitOfflineReconciliationBody,
  options: RequestOptions = {},
): Promise<OfflineReconciliationReceipt> {
  const response = await client.post<OfflineReconciliationReceipt>(
    '/offline-reconciliation',
    body,
    options,
  );
  return response.data;
}

export interface OfflineReconciliationItem {
  id: string;
  original_auth_user_id: string;
  original_employee_id: string | null;
  original_employee_name: string | null;
  submitted_by_employee_id: string;
  submitted_by_name: string;
  client_change_id: string;
  item_kind: 'change' | 'photo';
  entity: string;
  entity_id: string;
  payload: Record<string, unknown>;
  client_timestamp: string | null;
  last_error: string | null;
  status: OfflineReconciliationStatus;
  resolution_note: string | null;
  resolved_by_employee_id: string | null;
  resolved_at: string | null;
  created_at: string;
}

export async function listOfflineReconciliation(
  client: ApiClient,
  params: {
    status?: OfflineReconciliationStatus | undefined;
    cursor?: string | null;
    limit?: number;
  } = {},
  options: RequestOptions = {},
): Promise<ListResult<OfflineReconciliationItem>> {
  const response = await client.get<{ items: OfflineReconciliationItem[] }>(
    '/offline-reconciliation',
    { ...options, query: { ...params } },
  );
  return { items: response.data.items, meta: response.meta };
}

export async function resolveOfflineReconciliation(
  client: ApiClient,
  itemId: string,
  body: { outcome: 'applied_manually' | 'dismissed'; note: string },
  options: RequestOptions = {},
): Promise<OfflineReconciliationItem> {
  const response = await client.post<OfflineReconciliationItem>(
    `/offline-reconciliation/${itemId}/resolve`,
    body,
    options,
  );
  return response.data;
}
