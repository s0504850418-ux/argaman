import { z } from 'zod';

import { VISIT_ASSIGNMENT_ROLES, VISIT_STATUSES } from '@argaman/shared-types';

import {
  clientChangeIdSchema,
  isoDateSchema,
  optionalText,
  paginationSchema,
  uuidSchema,
} from './primitives.ts';

/**
 * A yes/no query flag. Strict on purpose: `z.coerce.boolean()` reads the
 * string "false" as true, and a filter that turns on when asked to be off
 * would show the office a list that is not the one it asked for.
 */
const queryFlag = z
  .enum(['true', 'false', '1', '0'])
  .nullish()
  .transform((value) => (value == null ? null : value === 'true' || value === '1'));

export const listVisitsQuerySchema = paginationSchema.extend({
  site_id: uuidSchema.nullish(),
  from: isoDateSchema.nullish(),
  to: isoDateSchema.nullish(),
  status: z.enum(VISIT_STATUSES).nullish(),
  /**
   * Future scheduled visits whose customer's latest answer is a request to
   * move them — "בקשות לשינוי מועד" (owner instruction, round 2a item 8,
   * 2026-09-29).
   */
  change_requested: queryFlag,
  /**
   * Only visits this employee is actually assigned to, through
   * `visit_assignments` (owner instruction, round 2d item 1.2). Staff only:
   * a customer sending it is refused, because assignment is hidden from
   * customers on the single-visit read as well.
   */
  technician_id: uuidSchema.nullish(),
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

/** A customer's two answers to an upcoming visit (owner instruction, round 2a item 8). */
export const VISIT_RESPONSE_ACTIONS = ['confirm', 'request_change'] as const;
export type VisitResponseAction = (typeof VISIT_RESPONSE_ACTIONS)[number];

/**
 * `POST /portal/visits/:id/respond` (owner instruction, round 2a item 8a,
 * 2026-09-29). A requested date belongs to a change request only — the
 * database refuses it on a confirmation too. Whether the date is in the
 * future, and whether the visit is far enough away to move, need the
 * business clock and are the handler's.
 */
export const respondToVisitSchema = z
  .object({
    action: z.enum(VISIT_RESPONSE_ACTIONS),
    requested_date: isoDateSchema.nullish(),
    note: optionalText(1000),
    client_change_id: clientChangeIdSchema.nullish(),
  })
  .refine((body) => body.action === 'request_change' || body.requested_date == null, {
    message: 'תאריך מבוקש נשלח רק עם בקשה לשינוי מועד.',
    path: ['requested_date'],
  });

export type RespondToVisitInput = z.infer<typeof respondToVisitSchema>;

/**
 * `POST /visits/:id/change-request/resolve` (owner instruction, round 2b item
 * 8, 2026-09-29): the office marks the customer's latest change request
 * handled — "טופל" — with an optional note the portal shows the customer.
 * Whether there is an open change request to resolve needs the answers table
 * and is the handler's.
 */
export const resolveVisitChangeRequestSchema = z.object({
  note: optionalText(2000),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type ResolveVisitChangeRequestInput = z.infer<typeof resolveVisitChangeRequestSchema>;

/**
 * `GET /portal/documents` (owner instruction, round 2a item 8b): the
 * customer's documents, newest first, a page at a time, optionally one site's.
 */
export const listPortalDocumentsQuerySchema = paginationSchema.extend({
  site_id: uuidSchema.nullish(),
});

export type ListPortalDocumentsQuery = z.infer<typeof listPortalDocumentsQuerySchema>;
