import { z } from 'zod';

import { CHECKLIST_ITEM_RESULTS } from '@argaman/shared-types';

import { clientChangeIdSchema, nonEmptyText, optionalText, uuidSchema } from './primitives.ts';

/**
 * Preventive maintenance checklists.
 *
 * `ERD.md` section 9 is short and this follows it exactly: a template is a name
 * and an array of item labels, and an instance is the per-item outcome filled
 * in during a visit. Nothing scores a checklist, nothing fails a visit because
 * of one, and no item is mandatory — none of that is written anywhere, and a
 * checklist that silently blocked a technician would be a rule nobody agreed.
 */

const checklistItemSchema = z.object({
  /** Stable per item, so an outcome survives the label being reworded. */
  key: nonEmptyText(64, 'מזהה פריט'),
  label: nonEmptyText(200, 'תיאור פריט'),
});

export const createChecklistTemplateSchema = z.object({
  name: nonEmptyText(120, 'שם הרשימה'),
  items: z.array(checklistItemSchema).min(1, 'בדיקות תחזוקה חייבות לכלול לפחות פריט אחד.').max(100),
});

export type CreateChecklistTemplateInput = z.infer<typeof createChecklistTemplateSchema>;

export const updateChecklistTemplateSchema = z.object({
  name: nonEmptyText(120, 'שם הרשימה').nullish(),
  items: z.array(checklistItemSchema).min(1).max(100).nullish(),
  /**
   * Retiring rather than deleting.
   *
   * An instance references its template, so a template that has ever been
   * filled in cannot be removed without taking a visit's record with it.
   */
  is_active: z.boolean().nullish(),
});

export type UpdateChecklistTemplateInput = z.infer<typeof updateChecklistTemplateSchema>;

const checklistResultSchema = z.object({
  result: z.enum(CHECKLIST_ITEM_RESULTS),
  note: optionalText(500),
});

export const recordChecklistSchema = z.object({
  template_id: uuidSchema,
  /** Per item key. Partial by design: a checklist is filled in as work is done. */
  results: z.record(z.string().min(1).max(64), checklistResultSchema),
  /** True when the technician is finished with it. */
  completed: z.boolean().default(false),
  /**
   * The version the device last saw. Absent on the first write, which is the
   * one that creates the instance.
   */
  expected_version: z.number().int().min(1).nullish(),
  client_change_id: clientChangeIdSchema.nullish(),
  /**
   * When the marks were made on the device, as an ISO instant (round 2c part
   * ד.8). The server stamps this call's items with it when it is plausible
   * (parses; at most ten minutes ahead; at most thirty days old —
   * `isPlausibleClientInstant` in @argaman/business-rules), and with its own
   * clock otherwise. Optional: an older client never sends it.
   */
  client_timestamp: z.iso
    .datetime({ offset: true, message: 'חותמת הזמן חייבת להיות תאריך ושעה תקינים.' })
    .nullish(),
});

export type RecordChecklistInput = z.infer<typeof recordChecklistSchema>;
