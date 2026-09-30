import type { ApiClient, RequestOptions } from './client.ts';

/**
 * The plan catalog — the packages the business sells (DECISIONS.md §29).
 *
 * Read by management and the office, who fill a site's plan in from it;
 * written by management alone. A site plan snapshots a template's terms, so an
 * edit here changes the next plan made from it and never one already agreed.
 */

export interface PlanTemplate {
  id: string;
  name: string;
  visits_per_month: number;
  /** Decimal string, e.g. `2.00`. */
  hours_per_visit: string;
  /** Before VAT. */
  monthly_price: string;
  /** Null when the package's emergency terms were never set. */
  sos_hourly_rate: string | null;
  /** False: retired — kept for the plans that name it, not offered again. */
  is_active: boolean;
  /**
   * How many sites hold a current plan made from this package (round 2c
   * item 3). Optional: the server does not send it yet, and every screen
   * renders a dash until it does.
   */
  linked_site_count?: number;
  created_at: string;
  updated_at: string;
  /**
   * How many sites hold a plan based on this template
   * (`site_plans.based_on_template_id`). Optional — round 2c asked the server
   * for it; a screen shows the count only when the server sends it.
   */
  linked_site_count?: number;
}

export interface PlanTemplateTerms {
  name: string;
  visits_per_month: number;
  hours_per_visit: string;
  monthly_price: string;
  sos_hourly_rate: string | null;
}

export async function listPlanTemplates(
  client: ApiClient,
  options: RequestOptions = {},
): Promise<PlanTemplate[]> {
  const response = await client.get<{ items: PlanTemplate[] }>('/plan-templates', options);
  return response.data.items;
}

export async function createPlanTemplate(
  client: ApiClient,
  body: PlanTemplateTerms,
  options: RequestOptions = {},
): Promise<PlanTemplate> {
  const response = await client.post<PlanTemplate>('/plan-templates', body, options);
  return response.data;
}

export interface UpdatePlanTemplateBody {
  name?: string | null;
  visits_per_month?: number | null;
  hours_per_visit?: string | null;
  monthly_price?: string | null;
  /** Omit to leave the rate alone; null clears it. */
  sos_hourly_rate?: string | null;
  is_active?: boolean | null;
}

export async function updatePlanTemplate(
  client: ApiClient,
  templateId: string,
  body: UpdatePlanTemplateBody,
  options: RequestOptions = {},
): Promise<PlanTemplate> {
  const response = await client.patch<PlanTemplate>(`/plan-templates/${templateId}`, body, options);
  return response.data;
}
