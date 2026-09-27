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
export interface BusinessSummary {
  /** The business date the counts are for. */
  as_of: string;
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
