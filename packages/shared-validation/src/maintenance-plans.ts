import { z } from 'zod';

import { clientChangeIdSchema, isoDateSchema, nonEmptyText, uuidSchema } from './primitives.ts';

/**
 * The preventive-maintenance plan of a site (round 2d part 2, owner
 * decisions 1-4).
 *
 * A row is: what (a checklist template, or a free "other" label) · how many
 * (a whole number, information for the technician, priced at nothing) · how
 * often (a closed list of month counts) · anchored from when. The label of a
 * template row is the template's name, taken by the server — the row and
 * the template never disagree about what the thing is called.
 */

export const MAINTENANCE_FREQUENCY_MONTHS = [1, 2, 3, 6, 12] as const;

const frequencySchema = z
  .number()
  .int()
  .refine(
    (value): value is (typeof MAINTENANCE_FREQUENCY_MONTHS)[number] =>
      (MAINTENANCE_FREQUENCY_MONTHS as readonly number[]).includes(value),
    { message: 'התדירות חייבת להיות אחת מהרשימה: חודש, חודשיים, 3, 6 או 12 חודשים.' },
  );

const quantitySchema = z
  .number()
  .int()
  .min(1, 'הכמות חייבת להיות מספר שלם של 1 לפחות.')
  .max(999, 'הכמות גדולה מדי.');

/** One row as the wizard and the create endpoint take it. */
export const maintenancePlanRowInputSchema = z
  .object({
    /** A checklist template, or null for a free "other" row. */
    template_id: uuidSchema.nullish(),
    /** Required exactly when there is no template; ignored when there is. */
    equipment_label: nonEmptyText(200, 'סוג הציוד').nullish(),
    quantity: quantitySchema,
    frequency_months: frequencySchema,
    /**
     * Absent, the server anchors the row to the site's plan start — the
     * wizard's default the owner asked for.
     */
    anchor_date: isoDateSchema.nullish(),
  })
  .superRefine((value, ctx) => {
    if ((value.template_id ?? null) === null && (value.equipment_label ?? null) === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['equipment_label'],
        message: 'שורה ללא תבנית חייבת לציין סוג ציוד.',
      });
    }
  });

export type MaintenancePlanRowInput = z.infer<typeof maintenancePlanRowInputSchema>;

export const createMaintenancePlanRowSchema = z.object({
  template_id: uuidSchema.nullish(),
  equipment_label: nonEmptyText(200, 'סוג הציוד').nullish(),
  quantity: quantitySchema,
  frequency_months: frequencySchema,
  anchor_date: isoDateSchema.nullish(),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type CreateMaintenancePlanRowInput = z.infer<typeof createMaintenancePlanRowSchema>;

export const updateMaintenancePlanRowSchema = z.object({
  equipment_label: nonEmptyText(200, 'סוג הציוד').nullish(),
  quantity: quantitySchema.nullish(),
  frequency_months: frequencySchema.nullish(),
  anchor_date: isoDateSchema.nullish(),
  /** False deactivates the row — removal that deletes nothing; true brings it back. */
  active: z.boolean().nullish(),
  /** The version the screen last saw; enforced when given. */
  expected_version: z.number().int().min(1).nullish(),
});

export type UpdateMaintenancePlanRowInput = z.infer<typeof updateMaintenancePlanRowSchema>;

/** The wizard's optional list, riding site setup and lead conversion. */
export const maintenanceRowsSchema = z.array(maintenancePlanRowInputSchema).max(50).nullish();
