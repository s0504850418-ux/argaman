import { z } from 'zod';

import { VISIT_ASSIGNMENT_ROLES, VISIT_STATUSES } from '@argaman/shared-types';

import {
  clientChangeIdSchema,
  isoDateSchema,
  optionalText,
  paginationSchema,
  uuidSchema,
} from './primitives.ts';

export const listVisitsQuerySchema = paginationSchema.extend({
  site_id: uuidSchema.nullish(),
  from: isoDateSchema.nullish(),
  to: isoDateSchema.nullish(),
  status: z.enum(VISIT_STATUSES).nullish(),
});

export type ListVisitsQuery = z.infer<typeof listVisitsQuerySchema>;

export const technicianDayQuerySchema = z.object({
  date: isoDateSchema,
});

export const assignVisitSchema = z.object({
  /**
   * The full set of technicians for the visit, not a delta.
   *
   * Sending the whole set makes reassignment idempotent: replaying the same
   * request produces the same assignment rather than adding a second one, and
   * removing someone is expressed by their absence instead of a separate call
   * that could be lost.
   */
  assignments: z
    .array(
      z.object({
        employee_id: uuidSchema,
        role_on_visit: z.enum(VISIT_ASSIGNMENT_ROLES).default('primary'),
      }),
    )
    .min(1, 'יש לשבץ לפחות טכנאי אחד.')
    .max(10)
    .refine(
      (assignments) =>
        new Set(assignments.map((assignment) => assignment.employee_id)).size ===
        assignments.length,
      'לא ניתן לשבץ את אותו טכנאי פעמיים לאותו ביקור.',
    ),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type AssignVisitInput = z.infer<typeof assignVisitSchema>;

export const cancelVisitSchema = z.object({
  reason: optionalText(2000),
  client_change_id: clientChangeIdSchema.nullish(),
});

export const updateVisitStatusSchema = z.object({
  status: z.enum(VISIT_STATUSES),
  /** Why, when the new status is `cancelled`. Saved on the visit and in the audit log. */
  reason: optionalText(2000),
  expected_version: z.number().int().positive().nullish(),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type UpdateVisitStatusInput = z.infer<typeof updateVisitStatusSchema>;
