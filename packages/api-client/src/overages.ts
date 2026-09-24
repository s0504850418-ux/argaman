import type { OverageStatus } from '@argaman/shared-types';

import type { ApiClient, RequestOptions } from './client.ts';
import type { ListResult } from './resources.ts';

/**
 * Time overages.
 *
 * The cost is a decimal string the technician typed, never a number and never
 * computed here: no hourly rate exists anywhere in the schema, and the figure
 * the customer approved is the figure that must appear everywhere afterwards.
 *
 * Four routes change one, and they are four rather than one because they are
 * four different acts by four different people. The customer decides their
 * own; the office records a decision that arrived by telephone; the office
 * hands an unanswered request to the manual track; management reviews an
 * approved one before finance may bill it.
 */
export interface OverageSummary {
  id: string;
  site_id: string;
  visit_id: string | null;
  ticket_id: string | null;
  sos_request_id: string | null;
  estimated_extra_minutes: number;
  /** Money, as a decimal string. */
  estimated_extra_cost: string;
  status: OverageStatus;
  reason: string;
  tolerance_applied: boolean;
  emergency_proceed: boolean;
  created_by_employee_id: string;
  management_reviewed_at: string | null;
  version: number;
  created_at: string;
  /**
   * The list only, staff only (2026-09-24): who made the latest decision —
   * an office member's name, or the customer's — and who reviewed it for
   * management. Null where nobody has yet. Absent from a customer's list and
   * from a server older than the fields.
   */
  decided_by_name?: string | null;
  decided_by_customer?: boolean | null;
  management_reviewed_by_name?: string | null;
}

/** One decision, with the hourly rate it was made at. */
export interface OverageApproval {
  approval_channel: string;
  decision: string;
  /** Money, as a decimal string. */
  rate_at_time_of_approval: string;
  note: string | null;
  decided_at: string;
}

export interface OverageDetail extends OverageSummary {
  approvals: OverageApproval[];
}

export interface ListOveragesParams {
  site_id?: string | undefined;
  status?: OverageStatus | undefined;
  /** Only the two waiting states. Sent only when true, like `open_only`. */
  pending_only?: true | undefined;
  cursor?: string | null | undefined;
  limit?: number | undefined;
}

export async function listOverages(
  client: ApiClient,
  params: ListOveragesParams = {},
  options: RequestOptions = {},
): Promise<ListResult<OverageSummary>> {
  const response = await client.get<{ items: OverageSummary[] }>('/overages', {
    ...options,
    query: { ...params },
  });
  return { items: response.data.items, meta: response.meta };
}

export async function getOverage(
  client: ApiClient,
  overageId: string,
  options: RequestOptions = {},
): Promise<OverageDetail> {
  const response = await client.get<OverageDetail>(`/overages/${overageId}`, options);
  return response.data;
}

/** The one piece of work the extra time was spent on. Exactly one, always. */
export type OverageSource =
  | { ticket_id: string; visit_id?: null; sos_request_id?: null }
  | { visit_id: string; ticket_id?: null; sos_request_id?: null }
  | { sos_request_id: string; ticket_id?: null; visit_id?: null };

export type CreateOverageBody = OverageSource & {
  estimated_extra_minutes: number;
  /** Money, as a decimal string: the estimate the customer will be shown. */
  estimated_extra_cost: string;
  reason: string;
  /** The work carried on before approval because stopping was not safe. Skips nothing. */
  emergency_proceed?: boolean;
  client_change_id?: string | null;
};

/**
 * Raises an overage on a ticket, a visit or an SOS request.
 *
 * Online only (OFFLINE_SYNC_SPEC.md section 1): outside the tolerance it asks
 * the account owner at once, and a request for approval that waited in a queue
 * would reach them after the work it describes. Inside the tolerance it is
 * recorded without asking anyone. Either way nothing is billed until the
 * decision and management review have both happened.
 *
 * Pass the same `idempotencyKey` on a retry, so a resubmitted form cannot raise
 * the same overage twice.
 */
export async function createOverage(
  client: ApiClient,
  body: CreateOverageBody,
  options: RequestOptions = {},
): Promise<OverageSummary> {
  const response = await client.post<OverageSummary>('/overages', body, options);
  return response.data;
}

export interface CustomerDecisionBody {
  decision: 'approved' | 'rejected';
  /** Optional here, unlike the manual route, where the note is the evidence. */
  note?: string | null;
  /**
   * The version the decision was made against.
   *
   * Sent so a request the office has already handed to the manual track is
   * refused rather than silently overwriting a decision made elsewhere; the
   * refusal carries the current record in `error.current`.
   */
  expected_version?: number | null;
  client_change_id?: string | null;
}

/**
 * The account owner's own decision, made in the customer app.
 *
 * Separate from `recordManualOverageApproval` because they are different acts:
 * this is the customer deciding, and the server records it against them with
 * the `customer_digital` channel. Nobody in the office can call it.
 */
export async function submitCustomerOverageDecision(
  client: ApiClient,
  overageId: string,
  body: CustomerDecisionBody,
  options: RequestOptions = {},
): Promise<OverageSummary> {
  const response = await client.post<OverageSummary>(
    `/overages/${overageId}/customer-decision`,
    body,
    options,
  );
  return response.data;
}

export interface ManualApprovalBody {
  decision: 'approved' | 'rejected';
  /** Required here alone: it is the record of how the answer arrived. */
  note: string;
  expected_version?: number | null;
  client_change_id?: string | null;
}

export async function recordManualOverageApproval(
  client: ApiClient,
  overageId: string,
  body: ManualApprovalBody,
  options: RequestOptions = {},
): Promise<OverageSummary> {
  const response = await client.post<OverageSummary>(
    `/overages/${overageId}/manual-approval`,
    body,
    options,
  );
  return response.data;
}

export async function handOverageToManual(
  client: ApiClient,
  overageId: string,
  body: { note?: string | null; client_change_id?: string | null } = {},
  options: RequestOptions = {},
): Promise<OverageSummary> {
  const response = await client.post<OverageSummary>(
    `/overages/${overageId}/manual-fallback`,
    body,
    options,
  );
  return response.data;
}

export async function reviewOverage(
  client: ApiClient,
  overageId: string,
  body: {
    note?: string | null;
    expected_version?: number | null;
    client_change_id?: string | null;
  } = {},
  options: RequestOptions = {},
): Promise<OverageSummary> {
  const response = await client.post<OverageSummary>(
    `/overages/${overageId}/management-review`,
    body,
    options,
  );
  return response.data;
}
