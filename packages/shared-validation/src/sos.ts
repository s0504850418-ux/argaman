import { z } from 'zod';

import { SOS_STATUSES } from '@argaman/shared-types';

import {
  clientChangeIdSchema,
  nonEmptyText,
  optionalText,
  paginationSchema,
  uuidSchema,
} from './primitives.ts';

/**
 * SOS request schemas.
 *
 * Two things are deliberately absent. There is no `requested_at`: the arrival
 * clock starts on the server, because a three-hour commitment measured from a
 * time the caller supplies is not a commitment. And there is no
 * `arrival_target_at`: it is derived, not negotiated.
 */

export const createSosSchema = z.object({
  site_id: uuidSchema,
  description: nonEmptyText(2000, 'תיאור התקלה'),
  /**
   * Who to send.
   *
   * Staff creating a request on behalf of a customer who telephoned already
   * know who is nearest, and ERD.md section 6 makes the assignment the default
   * routing target rather than an exclusive claim. Absent — always, for a
   * customer, whose value here is ignored — it falls back to the site's regular
   * technician.
   */
  assigned_employee_id: uuidSchema.nullish(),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type CreateSosInput = z.infer<typeof createSosSchema>;

export const claimSosSchema = z.object({
  client_change_id: clientChangeIdSchema.nullish(),
});

export const escalateSosSchema = z.object({
  reason: optionalText(2000),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type EscalateSosInput = z.infer<typeof escalateSosSchema>;

/**
 * The rest of the handling states.
 *
 * `claimed` and `escalated` have endpoints of their own because they are
 * distinct acts with distinct rules; `en_route` and `resolved` are the
 * technician working the call they already hold.
 */
export const updateSosStatusSchema = z.object({
  status: z.enum(SOS_STATUSES),
  note: optionalText(2000),
  expected_version: z.number().int().positive().nullish(),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type UpdateSosStatusInput = z.infer<typeof updateSosStatusSchema>;

export const listSosQuerySchema = paginationSchema.extend({
  site_id: uuidSchema.nullish(),
  status: z.enum(SOS_STATUSES).nullish(),
  /** Only requests that have not been resolved. What a dispatch board shows. */
  open_only: z.coerce.boolean().nullish(),
});

export type ListSosQuery = z.infer<typeof listSosQuerySchema>;

export const markSosArrivedSchema = z.object({
  client_change_id: clientChangeIdSchema.nullish(),
});
