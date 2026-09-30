import type { ApiClient, RequestOptions } from './client.ts';

/**
 * The owner's home screen, the half that is counts.
 *
 * `GET /business-summary` answers "how is the business" with numbers that are
 * each a `count(*)` over a status the state machines define: active customers
 * and sites, today's visits by status, the tickets still open by status, the
 * open emergencies and the one that has waited longest. The money half of the
 * same screen is `getFinancialDashboard`, bounded to the month by the caller.
 *
 * Exact counts, not page sizes: the list endpoints answer with a page and a
 * page is a floor, which is not what a summary screen should say.
 */
/** A short list and the full count behind it: "and N more" is `count - items.length`. */
export interface AttentionList<TItem> {
  count: number;
  items: TItem[];
}

/**
 * "What needs me now" — the first layer of the owner's home (owner
 * instruction, 2026-09-27, evening). Six lists in the owner's order; an empty
 * one is left off the screen. Each row names the record it opens. The two
 * definitions no document gave — finished-and-not-billed and late in paying —
 * are stated where they are computed, `server-core/src/owner-attention.ts`.
 */
export interface OwnerAttention {
  /** How many rows each list carries at most. */
  rows_per_list: number;
  /** Emergency calls still open, the longest-waiting first → the call. */
  open_sos: AttentionList<{
    id: string;
    site_id: string;
    site_name: string;
    status: string;
    requested_at: string;
    arrival_target_at: string;
    commitment_starts_at: string;
    /** Still open six hours after the commitment started (DECISIONS.md §39). */
    long_open: boolean;
  }>;
  /** Approved by the customer or the office, waiting for management's review → the overage. */
  overages_awaiting_review: AttentionList<{
    id: string;
    site_id: string;
    site_name: string;
    reason: string;
    estimated_extra_cost: string;
    approved_at: string | null;
  }>;
  /** Visits tomorrow with no technician assigned → the visit. */
  unassigned_visits_tomorrow: AttentionList<{
    id: string;
    site_id: string;
    site_name: string;
    scheduled_start_time: string;
  }> & { date: string };
  /**
   * Future scheduled visits whose customer asked to move them, the nearest
   * first → the visit (round 2a item 8, 2026-09-29). Optional for an older
   * server.
   */
  visit_change_requests?: AttentionList<{
    id: string;
    site_id: string;
    site_name: string;
    scheduled_date: string;
    scheduled_start_time: string;
    /** The date the customer asked for, when they named one. */
    requested_date: string | null;
    note: string | null;
    responded_at: string;
    responded_by_name: string;
  }>;
  /** Finished and not billed → the call, or the billing run for the site. */
  unbilled_work: AttentionList<{
    kind: 'sos' | 'overage' | 'quote' | 'surcharge';
    id: string;
    site_id: string;
    site_name: string;
    finished_at: string | null;
    /** Before VAT; null for a call, which is priced from its times. */
    amount: string | null;
    /** Closed without a departure: management decides before any charge (§39). */
    awaiting_decision: boolean;
    /** Opened from the call itself rather than billed by the run. */
    needs_the_call: boolean;
  }>;
  /** Customers with an unpaid charge past its own due date (payment terms vary per customer) → the customer card. */
  late_customers: AttentionList<{
    customer_id: string;
    customer_name: string;
    /** With VAT, less credits; never more than the customer's open balance. */
    overdue_amount: string;
    oldest_charge_at: string;
    /** The oldest overdue charge's own due date. */
    oldest_charge_due_at: string;
    charge_count: number;
  }>;
  /** Leads whose follow-up date has passed → the lead. */
  overdue_leads: AttentionList<{
    id: string;
    business_name: string;
    stage: string;
    next_follow_up_at: string;
  }>;
}

export interface BusinessSummary {
  /** The business date the counts are for. */
  as_of: string;
  /** "What needs me now". Optional for an older server. */
  attention?: OwnerAttention;
  /**
   * Tickets closed this month whose actual time is more than half again, or
   * less than half, of their tier's hour (DECISIONS.md §40). Optional for an
   * older server.
   */
  tickets_tier_gap?: {
    id: string;
    title: string;
    site_id: string;
    site_name: string;
    tier_code: string;
    estimate_minutes: number;
    actual_minutes: number;
  }[];
  customers: { active: number };
  sites: { active: number };
  visits_today: { scheduled: number; in_progress: number; completed: number; cancelled: number };
  /**
   * "Technicians in the field now" (DECISIONS.md §28, amended 2026-09-29):
   * distinct technicians on live assignments of today's visits in progress.
   * Optional for an older server.
   */
  technicians_in_field?: number;
  /** The statuses in which a ticket is still somebody's work. */
  tickets_open: { open: number; assigned_to_visit: number; in_progress: number };
  sos_open: {
    count: number;
    /** The open call that has been waiting longest, or null when none is open. */
    oldest: {
      id: string;
      site_id: string;
      site_name: string;
      status: string;
      requested_at: string;
      arrival_target_at: string;
    } | null;
    /** The threshold, in hours from the commitment start (DECISIONS.md §39). */
    long_open_hours?: number;
    /** Calls still open that many hours after their commitment started. */
    long_open?: {
      id: string;
      site_id: string;
      site_name: string;
      status: string;
      commitment_starts_at: string;
      technician_arrived_at: string | null;
    }[];
    /** Closed with an arrival and no departure, waiting for management. */
    awaiting_billing_decision?: number;
  };
}

export async function getBusinessSummary(
  client: ApiClient,
  options: RequestOptions = {},
): Promise<BusinessSummary> {
  const response = await client.get<BusinessSummary>('/business-summary', options);
  return response.data;
}

/**
 * The operations dashboard (round 2d item 1.6): the top of the home screen
 * for the owner and the office, counts with no money in them. "Done" counts a
 * visit from the technician's arrival (`actual_start_at`), and "technicians
 * in the field" includes the handler of an open emergency who arrived and has
 * not departed.
 */
export interface OpsSummary {
  as_of: string;
  today: string;
  month: { from: string; to: string };
  technicians_in_field: number;
  customers: { active: number };
  visits: {
    today: { planned: number; done: number };
    month: { planned: number; done: number };
  };
}

export async function getOpsSummary(
  client: ApiClient,
  options: RequestOptions = {},
): Promise<OpsSummary> {
  const response = await client.get<OpsSummary>('/ops-summary', options);
  return response.data;
}
