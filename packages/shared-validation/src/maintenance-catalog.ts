import { z } from 'zod';

import {
  moneySchema,
  nonEmptyText,
  optionalText,
  positiveInteger,
  uuidSchema,
} from './primitives.ts';
import { hoursPerVisitSchema } from './plans.ts';

/**
 * The maintenance catalog (DECISIONS.md §36): tiers A/B/C, the work each one
 * includes, fixed-price surcharges and the reasons an emergency call is opened.
 *
 * Everything is edited in place and retired rather than deleted, like the plan
 * catalog. Nothing is charged from it yet, so an edit changes what staff read
 * and nothing that was billed.
 *
 * The three tiers are fixed; they are edited, never added. Items, surcharges
 * and SOS reasons are added and retired freely.
 */

const sortOrder = z.number().int().min(0).max(10_000);

/** Absent leaves the value alone; null or an empty string clears it. */
const clearableNote = z
  .string()
  .trim()
  .max(80)
  .nullable()
  .optional()
  .transform((value) => (value === '' ? null : value));

/** Absent leaves the value alone; null clears the limit. */
const clearableLimit = positiveInteger('המגבלה').max(100).nullable().optional();

export const updateMaintenanceTierSchema = z.object({
  name: nonEmptyText(60, 'שם התעריף').nullish(),
  max_items: clearableLimit,
  max_repairs_per_item: clearableLimit,
  /** Hours of the monthly quota one use is worth. */
  quota_hours: hoursPerVisitSchema.nullish(),
  is_active: z.boolean().nullish(),
});

export type UpdateMaintenanceTierInput = z.infer<typeof updateMaintenanceTierSchema>;

export const createMaintenanceItemSchema = z.object({
  tier_id: uuidSchema,
  name: nonEmptyText(120, 'שם הפריט'),
  /** A limit stated with the item: "עד 2 מ"ר". */
  limit_note: optionalText(80),
  sort_order: sortOrder.nullish(),
});

export type CreateMaintenanceItemInput = z.infer<typeof createMaintenanceItemSchema>;

export const updateMaintenanceItemSchema = z.object({
  tier_id: uuidSchema.nullish(),
  name: nonEmptyText(120, 'שם הפריט').nullish(),
  limit_note: clearableNote,
  sort_order: sortOrder.nullish(),
  is_active: z.boolean().nullish(),
});

export type UpdateMaintenanceItemInput = z.infer<typeof updateMaintenanceItemSchema>;

export const createMaintenanceSurchargeSchema = z.object({
  name: nonEmptyText(120, 'שם התוספת'),
  /** Before VAT. */
  amount: moneySchema.refine((value) => Number(value) > 0, 'הסכום חייב להיות גדול מאפס.'),
  sort_order: sortOrder.nullish(),
});

export type CreateMaintenanceSurchargeInput = z.infer<typeof createMaintenanceSurchargeSchema>;

export const updateMaintenanceSurchargeSchema = z.object({
  name: nonEmptyText(120, 'שם התוספת').nullish(),
  amount: createMaintenanceSurchargeSchema.shape.amount.nullish(),
  sort_order: sortOrder.nullish(),
  is_active: z.boolean().nullish(),
});

export type UpdateMaintenanceSurchargeInput = z.infer<typeof updateMaintenanceSurchargeSchema>;

export const createSosTriggerReasonSchema = z.object({
  name: nonEmptyText(80, 'שם העילה'),
  sort_order: sortOrder.nullish(),
});

export type CreateSosTriggerReasonInput = z.infer<typeof createSosTriggerReasonSchema>;

export const updateSosTriggerReasonSchema = z.object({
  name: nonEmptyText(80, 'שם העילה').nullish(),
  sort_order: sortOrder.nullish(),
  is_active: z.boolean().nullish(),
});

export type UpdateSosTriggerReasonInput = z.infer<typeof updateSosTriggerReasonSchema>;
