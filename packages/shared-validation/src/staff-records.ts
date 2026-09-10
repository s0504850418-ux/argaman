import { z } from 'zod';

import {
  clientChangeIdSchema,
  isoDateSchema,
  nonEmptyText,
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
});

export type ListAuditLogQuery = z.infer<typeof listAuditLogQuerySchema>;
