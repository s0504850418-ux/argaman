import { z } from 'zod';

import { PLAN_TYPES, VISIT_FREQUENCIES } from '@argaman/shared-types';

import {
  clientChangeIdSchema,
  isoDateSchema,
  localTimeSchema,
  moneySchema,
  optionalText,
  positiveInteger,
  uuidSchema,
} from './primitives.ts';

/**
 * Plan change, freeze, and the recurring pattern a schedule is generated from.
 *
 * The terms are submitted in full rather than as a patch. A plan change is a
 * new version, not an edit — `site_plans` rows are never updated to change
 * price or terms — so a partial body would leave the server guessing which
 * fields the caller meant to carry forward.
 */

/**
 * Hours per visit as a decimal string, for the same reason money is one.
 *
 * A JSON number cannot represent 2.5 hours' worth of arithmetic without
 * eventually disagreeing with the `numeric(5,2)` column it lands in.
 */
export const hoursPerVisitSchema = z
  .string()
  .regex(/^\d{1,3}(\.\d{1,2})?$/, 'שעות לביקור חייבות להיות מספר עם עד שתי ספרות אחרי הנקודה.')
  .refine((value) => Number(value) > 0, 'שעות לביקור חייבות להיות גדולות מאפס.');

export const recurringPatternSchema = z.object({
  frequency: z.enum(VISIT_FREQUENCIES),
  /** 0 is Sunday. Business days are Sunday to Thursday. */
  day_of_week: z.number().int().min(0).max(6),
  start_time_local: localTimeSchema,
  duration_minutes: positiveInteger('משך ביקור').max(24 * 60),
  /**
   * What a biweekly or custom cadence is counted from.
   *
   * Without it the sequence would depend on when the generator happened to
   * run, and a biweekly schedule would drift by a week.
   */
  anchor_date: isoDateSchema,
  interval_days: positiveInteger('מרווח בימים').max(365).nullish(),
});

export type RecurringPatternInput = z.infer<typeof recurringPatternSchema>;

const planTermsShape = {
  plan_type: z.enum(PLAN_TYPES).default('standard'),
  based_on_template_id: uuidSchema.nullish(),
  visits_per_month: positiveInteger('ביקורים בחודש').max(31),
  hours_per_visit: hoursPerVisitSchema,
  monthly_price: moneySchema,
  /**
   * What an emergency call-out costs per hour under these terms.
   *
   * A term of the package like every other field here, so it is versioned with
   * them: an old call-out is billed at the rate the customer had on the day.
   * Optional because a package whose emergency terms nobody has set yet is a
   * real state — the billing run reports such a call-out rather than pricing
   * it, which is better than a figure nobody chose.
   */
  sos_hourly_rate: moneySchema.nullish(),
  min_visits_guaranteed: z.number().int().min(0).max(31).nullish(),
  discount_notes: optionalText(1000),
};

export const changePlanSchema = z
  .object({
    ...planTermsShape,
    /** When the new version takes effect. Never today: notice is thirty days. */
    valid_from: isoDateSchema,
    change_reason: optionalText(1000),
    /**
     * The schedule the new version generates. Omitted leaves the existing
     * pattern in force, which is the common case for a price-only change.
     */
    pattern: recurringPatternSchema.nullish(),
    client_change_id: clientChangeIdSchema.nullish(),
  })
  .refine((value) => value.plan_type === 'frozen' || value.min_visits_guaranteed == null, {
    message: 'מינימום ביקורים מובטח רלוונטי רק למסלול מוקפא.',
    path: ['min_visits_guaranteed'],
  });

export type ChangePlanInput = z.infer<typeof changePlanSchema>;

/**
 * A new site's first plan, sent with the site itself (`POST /sites`, round 2a
 * item 9: the set-up wizard may not finish without one).
 *
 * The same terms a plan change takes, with the pattern required: a site's
 * visits are generated from its pattern, and a first plan with none rolls
 * forward nothing at all — which is what the plan screens had been doing,
 * since neither ever sent one. A standard plan only: a new customer is not
 * frozen on the day it signs.
 */
export const initialPlanSchema = z.object({
  based_on_template_id: uuidSchema.nullish(),
  visits_per_month: planTermsShape.visits_per_month,
  hours_per_visit: planTermsShape.hours_per_visit,
  monthly_price: planTermsShape.monthly_price,
  sos_hourly_rate: planTermsShape.sos_hourly_rate,
  discount_notes: planTermsShape.discount_notes,
  valid_from: isoDateSchema,
  change_reason: optionalText(1000),
  pattern: recurringPatternSchema,
});

export type InitialPlanInput = z.infer<typeof initialPlanSchema>;

/**
 * Freezing takes only what is negotiated per customer.
 *
 * The rest is derived from the plan in force — half the price and two
 * guaranteed visits are the confirmed defaults — so the office does not
 * retype terms the system already holds, and cannot mistype them.
 */
export const freezePlanSchema = z.object({
  valid_from: isoDateSchema,
  monthly_price: moneySchema.nullish(),
  min_visits_guaranteed: z.number().int().min(0).max(31).nullish(),
  change_reason: optionalText(1000),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type FreezePlanInput = z.infer<typeof freezePlanSchema>;

/**
 * Filling the rolling generation window.
 *
 * Scoped to one site, or to every site the caller can reach. The horizon is
 * not a parameter: it is a business constant, and letting a caller extend it
 * would let one request create years of visits.
 */
export const generateVisitsSchema = z.object({
  site_id: uuidSchema.nullish(),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type GenerateVisitsInput = z.infer<typeof generateVisitsSchema>;
