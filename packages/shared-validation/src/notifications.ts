import { z } from 'zod';

import { paginationSchema } from './primitives.ts';

/**
 * The in-app inbox.
 *
 * There is no schema here for sending anything. A notification is never
 * composed by a client: it is a delivery of a business event the server
 * already recorded, so the only thing a caller can say about one is which of
 * their own they want to see and which they have read.
 */

export const listNotificationsQuerySchema = paginationSchema.extend({
  /** The badge count's list — what is waiting rather than what happened. */
  unread_only: z.coerce.boolean().nullish(),
});

export type ListNotificationsQuery = z.infer<typeof listNotificationsQuerySchema>;

/**
 * Marking several notifications read at once (owner instruction 7ד,
 * 2026-09-24: 214 unread and one button per row).
 *
 * Either the ones chosen, or every unread one the caller has. Never somebody
 * else's: the recipient is still the authenticated actor, and an id that is not
 * theirs is simply not updated.
 */
export const markNotificationsReadSchema = z
  .object({
    ids: z
      .array(z.uuid({ message: 'מזהה אינו תקין.' }))
      .min(1)
      .max(500)
      .nullish(),
    all_unread: z.literal(true).nullish(),
  })
  .refine((value) => (value.ids != null) !== (value.all_unread === true), {
    message: 'יש לבחור התראות, או לסמן את כולן.',
    path: ['ids'],
  });

export type MarkNotificationsReadInput = z.infer<typeof markNotificationsReadSchema>;

/**
 * Reading the sink (release gates item 25): what was routed away from a
 * provider, newest first. Owner only. Narrowed to one record — a test call,
 * a ticket — or to one reason.
 */
export const listNotificationSinkQuerySchema = paginationSchema.extend({
  related_entity_id: z.uuid({ message: 'מזהה אינו תקין.' }).nullish(),
  reason: z.enum(['environment', 'test_call']).nullish(),
});

export type ListNotificationSinkQuery = z.infer<typeof listNotificationSinkQuerySchema>;
