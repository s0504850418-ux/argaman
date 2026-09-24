import { z } from 'zod';

import { moneySchema, nonEmptyText, positiveInteger } from './primitives.ts';
import { hoursPerVisitSchema } from './plans.ts';

/**
 * The plan catalog — the packages the business sells (DECISIONS.md §29).
 *
 * A template is what a site plan is filled in from, not what it points at: a
 * site plan snapshots the terms, so editing a template changes the next plan
 * made from it and never one already agreed. That is why a template may simply
 * be edited in place, where a site plan may not.
 *
 * Retiring rather than deleting, for the same reason as a checklist: a site
 * plan names the template it came from.
 */

const templateTerms = {
  name: nonEmptyText(120, 'שם המסלול'),
  visits_per_month: positiveInteger('ביקורים בחודש').max(31),
  hours_per_visit: hoursPerVisitSchema,
  monthly_price: moneySchema,
  /** Null for a package whose emergency terms nobody has set yet (§1). */
  sos_hourly_rate: moneySchema.nullish(),
};

export const createPlanTemplateSchema = z.object(templateTerms);

export type CreatePlanTemplateInput = z.infer<typeof createPlanTemplateSchema>;

export const updatePlanTemplateSchema = z.object({
  name: templateTerms.name.nullish(),
  visits_per_month: templateTerms.visits_per_month.nullish(),
  hours_per_visit: templateTerms.hours_per_visit.nullish(),
  monthly_price: templateTerms.monthly_price.nullish(),
  /** Absent leaves the rate alone; an explicit null clears it. */
  sos_hourly_rate: moneySchema.nullable().optional(),
  is_active: z.boolean().nullish(),
});

export type UpdatePlanTemplateInput = z.infer<typeof updatePlanTemplateSchema>;
