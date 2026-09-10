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
