import { z } from 'zod';

import { OFFLINE_RECONCILIATION_STATUSES } from '@argaman/shared-types';

import { nonEmptyText, paginationSchema, uuidSchema } from './primitives.ts';

/**
 * Unsent offline work, handed to the office (OFFLINE_SYNC_SPEC.md section 7).
 *
 * The phone sends exactly what it had queued — the device's own record of each
 * change or photo — and the office reads it. Nothing here is applied, so the
 * payload is bounded and must be an object, but it is not re-validated as an
 * operation: a change that was legal two days ago is evidence of what the
 * technician did, whether or not it is legal now.
 */

export const OFFLINE_RECONCILIATION_MAX_ITEMS = 500;

const reconciliationItemSchema = z.object({
  kind: z.enum(['change', 'photo']),
  client_change_id: uuidSchema,
  entity: nonEmptyText(40, 'סוג הרשומה'),
  entity_id: nonEmptyText(200, 'מזהה הרשומה'),
  payload: z
    .record(z.string(), z.unknown())
    .refine((value) => JSON.stringify(value).length <= 20_000, 'תוכן הפריט גדול מדי.'),
  client_timestamp: z.iso.datetime({ offset: true }).nullish(),
  last_error: z.string().max(2000).nullish(),
});

export const submitOfflineReconciliationSchema = z.object({
  /** Whose sealed database the items came from. */
  original_auth_user_id: uuidSchema,
  items: z
    .array(reconciliationItemSchema)
    .min(1, 'אין פריטים להעברה.')
    .max(OFFLINE_RECONCILIATION_MAX_ITEMS, 'יותר מדי פריטים בהעברה אחת.'),
});

export type SubmitOfflineReconciliationInput = z.infer<typeof submitOfflineReconciliationSchema>;

export const listOfflineReconciliationQuerySchema = paginationSchema.extend({
  status: z.enum(OFFLINE_RECONCILIATION_STATUSES).nullish(),
});

export type ListOfflineReconciliationQuery = z.infer<typeof listOfflineReconciliationQuerySchema>;

export const resolveOfflineReconciliationSchema = z.object({
  outcome: z.enum(['applied_manually', 'dismissed']),
  /** Required: the record of what the office did, for the technician and the audit. */
  note: nonEmptyText(2000, 'תיעוד הטיפול'),
});

export type ResolveOfflineReconciliationInput = z.infer<typeof resolveOfflineReconciliationSchema>;
