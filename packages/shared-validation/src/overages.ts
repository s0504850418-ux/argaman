import { z } from 'zod';

import { OVERAGE_STATUSES } from '@argaman/shared-types';

import {
  clientChangeIdSchema,
  moneySchema,
  nonEmptyText,
  optionalText,
  paginationSchema,
  positiveInteger,
  uuidSchema,
} from './primitives.ts';

/**
 * Time overage schemas.
 *
 * The estimated cost is submitted, not computed. No hourly rate exists
 * anywhere in the schema, and deriving a figure here would mean the system
 * quoting a number nobody agreed to — the technician estimates the extra time
 * and its cost, and that is what the customer is shown and approves.
 */

export const createOverageSchema = z
  .object({
    /** Exactly one source. An overage always comes from a specific piece of work. */
    visit_id: uuidSchema.nullish(),
    ticket_id: uuidSchema.nullish(),
    sos_request_id: uuidSchema.nullish(),

    estimated_extra_minutes: positiveInteger('זמן נוסף').max(24 * 60),
    estimated_extra_cost: moneySchema,
    reason: nonEmptyText(2000, 'סיבת החריגה'),

    /**
     * The technician could not safely stop and carried on before approval.
     *
     * It does not skip anything: the request still has to reach management
     * review before it can become a charge (STATE_MACHINES.md section 4).
     */
    emergency_proceed: z.boolean().default(false),
    client_change_id: clientChangeIdSchema.nullish(),
  })
  .refine(
    (value) =>
      [value.visit_id, value.ticket_id, value.sos_request_id].filter((id) => id != null).length ===
      1,
    { message: 'יש לציין מקור אחד בדיוק לחריגה.', path: ['ticket_id'] },
  );

export type CreateOverageInput = z.infer<typeof createOverageSchema>;

/**
 * The customer's own decision on the digital request.
 *
 * Approve or reject only. There is no third option and no timeout that decides
 * for them — a request nobody answered falls back to a human, never to an
 * approval.
 */
export const customerDecisionSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  note: optionalText(2000),
  expected_version: z.number().int().positive().nullish(),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type CustomerDecisionInput = z.infer<typeof customerDecisionSchema>;

/**
 * Manual approval, for a customer who could not be reached.
 *
 * `approved_at_source` records how the answer actually arrived — a phone call,
 * a message — because a manual approval with no provenance is indistinguishable
 * from someone in the office deciding on the customer's behalf.
 */
export const manualApprovalSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  note: nonEmptyText(2000, 'תיעוד האישור'),
  expected_version: z.number().int().positive().nullish(),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type ManualApprovalInput = z.infer<typeof manualApprovalSchema>;

export const managementReviewSchema = z.object({
  note: optionalText(2000),
  expected_version: z.number().int().positive().nullish(),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type ManagementReviewInput = z.infer<typeof managementReviewSchema>;

/** Moving an unanswered request to the manual track. Never an approval. */
export const escalateToManualSchema = z.object({
  note: optionalText(2000),
  client_change_id: clientChangeIdSchema.nullish(),
});

export const listOveragesQuerySchema = paginationSchema.extend({
  site_id: uuidSchema.nullish(),
  status: z.enum(OVERAGE_STATUSES).nullish(),
  /** Only the ones still waiting on somebody. What an approvals queue shows. */
  pending_only: z.coerce.boolean().nullish(),
});

export type ListOveragesQuery = z.infer<typeof listOveragesQuerySchema>;
