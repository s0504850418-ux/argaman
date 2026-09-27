import { z } from 'zod';

import {
  clientChangeIdSchema,
  isoDateSchema,
  nonEmptyText,
  optionalText,
  paginationSchema,
  uuidSchema,
} from './primitives.ts';

/**
 * The maintenance catalog at work (DECISIONS.md section 40, 2026-09-27): the
 * quota ledger and the surcharges a customer approves before the work.
 */

export const quotaQuerySchema = z.object({
  /** The first day of the month; the current business month when absent. */
  period: isoDateSchema
    .refine((value) => value.endsWith('-01'), 'התקופה היא חודש: היום הראשון בחודש.')
    .nullish(),
});

export type QuotaQuery = z.infer<typeof quotaQuerySchema>;

/** A catalog surcharge applied to exactly one piece of work. */
export const requestSurchargeSchema = z
  .object({
    surcharge_id: uuidSchema,
    ticket_id: uuidSchema.nullish(),
    visit_id: uuidSchema.nullish(),
    sos_request_id: uuidSchema.nullish(),
    note: optionalText(2000),
    client_change_id: clientChangeIdSchema.nullish(),
  })
  .refine(
    (value) =>
      [value.ticket_id, value.visit_id, value.sos_request_id].filter((id) => id != null).length ===
      1,
    { message: 'יש לציין עבודה אחת בדיוק: קריאה, ביקור או קריאת חירום.', path: ['ticket_id'] },
  );

export type RequestSurchargeInput = z.infer<typeof requestSurchargeSchema>;

export const SURCHARGE_APPROVAL_CHANNELS = ['phone', 'whatsapp', 'email', 'in_person'] as const;

/** The customer decides in the app. */
export const customerSurchargeDecisionSchema = z.object({
  decision: z.enum(['approved', 'declined']),
  reason: optionalText(2000),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type CustomerSurchargeDecisionInput = z.infer<typeof customerSurchargeDecisionSchema>;

/**
 * The office records a decision the customer gave another way: who, and
 * through which channel. The approval is recorded or there is no charge.
 */
export const recordSurchargeDecisionSchema = z.object({
  decision: z.enum(['approved', 'declined']),
  channel: z.enum(SURCHARGE_APPROVAL_CHANNELS),
  approver_name: nonEmptyText(200, 'שם המאשר'),
  reason: optionalText(2000),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type RecordSurchargeDecisionInput = z.infer<typeof recordSurchargeDecisionSchema>;

export const listSurchargesQuerySchema = paginationSchema.extend({
  site_id: uuidSchema.nullish(),
  ticket_id: uuidSchema.nullish(),
  visit_id: uuidSchema.nullish(),
  sos_request_id: uuidSchema.nullish(),
  status: z.enum(['pending_approval', 'approved', 'declined', 'cancelled']).nullish(),
});

export type ListSurchargesQuery = z.infer<typeof listSurchargesQuerySchema>;
