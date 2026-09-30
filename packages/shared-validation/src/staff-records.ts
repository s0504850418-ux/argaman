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
 * Two staff-only records: a remark about a site, and the audit trail.
 *
 * Neither is ever composed by a customer, and the audit trail is never
 * composed by anybody — every entry is written by the operation it describes,
 * so there is no create schema for one here and there never will be.
 */

export const createInternalNoteSchema = z.object({
  body: nonEmptyText(2000, 'תוכן ההערה'),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type CreateInternalNoteInput = z.infer<typeof createInternalNoteSchema>;

export const listAuditLogQuerySchema = paginationSchema.extend({
  /** The table an entry is about, e.g. `tickets`. */
  entity_type: nonEmptyText(64, 'סוג ישות').nullish(),
  entity_id: uuidSchema.nullish(),
  site_id: uuidSchema.nullish(),
  /** The exact action, e.g. `plan.changed`. */
  action: nonEmptyText(64, 'פעולה').nullish(),
  actor_employee_id: uuidSchema.nullish(),
  from: isoDateSchema.nullish(),
  to: isoDateSchema.nullish(),
  /**
   * Only the entries made with the super-admin boundary override enabled.
   *
   * Doc 2 §19.18 requires every use of that flag to be logged; a filter is
   * what makes the log answer the question it was written for.
   */
  override_used: z.coerce.boolean().nullish(),
  /**
   * Free-text search on the server (round 2d item 1.3): the actor's name,
   * the Hebrew words of the action and the entity (through the shared label
   * table), the raw codes, and the entity/request ids. Same shape as the
   * leads list's `q`.
   */
  q: optionalText(200),
});

export type ListAuditLogQuery = z.infer<typeof listAuditLogQuerySchema>;
