import { z } from 'zod';

import { ATTACHMENT_TAGS, TICKET_PRIORITIES, TICKET_STATUSES } from '@argaman/shared-types';

import {
  clientChangeIdSchema,
  isoDateSchema,
  nonEmptyText,
  optionalText,
  paginationSchema,
  positiveInteger,
  uploadMetadataSchema,
  uuidSchema,
} from './primitives.ts';

/**
 * Ticket request schemas.
 *
 * Shared by the Edge Function entry points and by the forms in all three apps,
 * so a field the server rejects is a field the form never submits.
 */

export const createTicketSchema = z.object({
  site_id: uuidSchema,
  /** Optional at creation: a ticket may be opened before a visit is chosen. */
  visit_id: uuidSchema.nullish(),
  title: nonEmptyText(200, 'כותרת'),
  description: optionalText(4000),
  priority: z.enum(TICKET_PRIORITIES).default('normal'),
  /** Advisory only. Never blocks the work and never gates a status change. */
  estimated_minutes: positiveInteger('זמן משוער')
    .max(24 * 60)
    .nullish(),
  /**
   * The catalog tier the work is planned against (DECISIONS.md section 40):
   * an estimate for planning and pre-approval, never what is deducted. Staff
   * only; a customer's value is ignored.
   */
  maintenance_tier_id: uuidSchema.nullish(),
  /**
   * Marks the new ticket as demonstration data (DECISIONS.md section 42,
   * round 2b item 10ז): the Staging E2E role smoke opens real-looking tickets
   * and tags them here, so the existing "הצג נתוני הדגמה" switch hides them
   * from daily work. The server honours it for STAFF callers only — for a
   * customer actor the field is ignored (the mass-assignment contract: a
   * customer must not hide their own request from a staff list whose switch
   * is off); the portal-created E2E ticket is swept by CI's database session
   * instead. The default is false: an ordinary ticket is real data, and a
   * ticket on a demonstration site is tagged by the inherit trigger
   * regardless.
   */
  is_demo: z.boolean().default(false),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type CreateTicketInput = z.infer<typeof createTicketSchema>;

/** Plans a ticket against a catalog tier, or clears it (null). */
export const setTicketTierSchema = z.object({
  maintenance_tier_id: uuidSchema.nullable(),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type SetTicketTierInput = z.infer<typeof setTicketTierSchema>;

export const updateTicketStatusSchema = z
  .object({
    status: z.enum(TICKET_STATUSES),
    /** Required when moving to incomplete; the state machine enforces it too. */
    incomplete_reason: optionalText(2000),
    /** Required when moving to assigned_to_visit. */
    visit_id: uuidSchema.nullish(),
    note: optionalText(2000),
    /**
     * The version the client last saw. Present for offline-originated changes,
     * where it is the optimistic concurrency check from
     * OFFLINE_SYNC_SPEC.md section 4; omitted for a plain online edit, which
     * has just read the record.
     */
    expected_version: z.number().int().positive().nullish(),
    client_change_id: clientChangeIdSchema.nullish(),
  })
  .refine((value) => value.status !== 'incomplete' || (value.incomplete_reason ?? '').length > 0, {
    message: 'יש לציין מדוע הקריאה לא הושלמה.',
    path: ['incomplete_reason'],
  })
  .refine((value) => value.status !== 'assigned_to_visit' || value.visit_id != null, {
    message: 'יש לבחור ביקור שאליו תשויך הקריאה.',
    path: ['visit_id'],
  });

export type UpdateTicketStatusInput = z.infer<typeof updateTicketStatusSchema>;

export const cancelTicketSchema = z.object({
  reason: optionalText(2000),
  client_change_id: clientChangeIdSchema.nullish(),
});

export const createTicketAttachmentSchema = uploadMetadataSchema.extend({
  tag: z.enum(ATTACHMENT_TAGS).default('general'),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type CreateTicketAttachmentInput = z.infer<typeof createTicketAttachmentSchema>;

export const listTicketsQuerySchema = paginationSchema.extend({
  site_id: uuidSchema.nullish(),
  visit_id: uuidSchema.nullish(),
  status: z.enum(TICKET_STATUSES).nullish(),
  from: isoDateSchema.nullish(),
  to: isoDateSchema.nullish(),
  /**
   * Only tickets whose visit this employee is actually assigned to, through
   * `visit_assignments` (owner instruction, round 2d item 1.2). Staff only:
   * a customer sending it is refused — assignment is staff information.
   */
  technician_id: uuidSchema.nullish(),
});

export type ListTicketsQuery = z.infer<typeof listTicketsQuerySchema>;

export type CancelTicketInput = z.infer<typeof cancelTicketSchema>;
