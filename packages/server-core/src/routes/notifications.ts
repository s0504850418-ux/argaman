import { API_ERROR_CODES } from '@argaman/shared-types';
import type { BusinessEventType, RequestContext } from '@argaman/shared-types';
import {
  listNotificationsQuerySchema,
  markNotificationsReadSchema,
} from '@argaman/shared-validation';
import type {
  ListNotificationsQuery,
  MarkNotificationsReadInput,
} from '@argaman/shared-validation';

import { ApiError } from '../errors.ts';
import { success } from '../http.ts';
import { decodeInstantCursor, nextInstantCursor, toIsoString } from '../pagination.ts';
import type { RouteDefinition } from '../router.ts';
import { listNotificationSinkRoute } from './notification-sink.ts';

export { listNotificationSinkRoute };

/**
 * The in-app inbox.
 *
 * API_CONTRACTS.md section 4 names both of these. They are the read side of
 * the `in_app` channel and nothing more: every row was written by the business
 * operation that caused it, inside that operation's transaction, so nothing
 * here creates a notification and nothing here sends one.
 *
 * Only the `in_app` channel appears. ERD.md section 11 attaches `read_at` to
 * in-app tracking specifically, and the reason is not arbitrary — a WhatsApp
 * message is read in WhatsApp, and listing it here would invite a person to
 * mark as read something they never saw. What the other channels did is a
 * delivery question, answered by the worker and its status column.
 *
 * There is no permission check, for the same reason `GET /me` has none: the
 * matrix governs access to business resources, and a person's own inbox is not
 * one of them. Both handlers are written so that the recipient is taken from
 * the authenticated actor and can never be supplied by the caller, which is
 * what makes the absence of a matrix row safe rather than an omission. The RLS
 * policy says the same thing at the data layer — `notification_deliveries` is
 * selectable only where the row's recipient is the caller.
 *
 * A delivery about a test SOS call (`test_mode`, release gates item 25) is
 * never listed, counted or marked here, and the RLS policy hides it too: it
 * went to the sink, and no real person is shown a fake emergency.
 */

interface NotificationRow {
  id: string;
  event_type: BusinessEventType;
  related_entity_type: string;
  related_entity_id: string;
  site_id: string | null;
  title: string;
  body: string;
  status: string;
  read_at: Date | null;
  created_at: Date;
}

function serialiseNotification(row: NotificationRow) {
  return {
    id: row.id,
    event_type: row.event_type,
    related_entity_type: row.related_entity_type,
    related_entity_id: row.related_entity_id,
    site_id: row.site_id,
    title: row.title,
    body: row.body,
    read_at: row.read_at === null ? null : toIsoString(row.read_at),
    created_at: toIsoString(row.created_at),
  };
}

/**
 * The two columns that identify the caller as a recipient.
 *
 * Returned as a pair rather than as one id, because the same uuid could in
 * principle belong to an employee and to a customer user; matching on the
 * column that corresponds to the actor's kind keeps one person's inbox from
 * ever resolving to another's.
 */
function recipientOf(context: RequestContext): {
  employeeId: string | null;
  customerUserId: string | null;
} {
  return context.actor.kind === 'employee'
    ? { employeeId: context.actor.employeeId, customerUserId: null }
    : { employeeId: null, customerUserId: context.actor.customerUserId };
}

export const listNotificationsRoute: RouteDefinition<never, ListNotificationsQuery> = {
  method: 'GET',
  pattern: '/notifications',
  querySchema: listNotificationsQuerySchema,
  handle: async ({ context, database, query, meta }) => {
    const recipient = recipientOf(context);

    const cursor = decodeInstantCursor(query.cursor);
    const rows = await database.query<NotificationRow>(
      `select d.id, e.event_type::text as event_type, e.related_entity_type,
              e.related_entity_id, e.site_id, d.title, d.body,
              d.status::text as status, d.read_at, d.created_at
         from public.notification_deliveries d
         join public.business_events e on e.id = d.business_event_id
        where d.channel = 'in_app' and not d.test_mode
          and ($1::uuid is not null and d.recipient_employee_id = $1::uuid
               or $2::uuid is not null and d.recipient_customer_user_id = $2::uuid)
          and ($3::boolean is not true or d.read_at is null)
          and ($4::timestamptz is null or (d.created_at, d.id) < ($4::timestamptz, $6::uuid))
        order by d.created_at desc, d.id desc
        limit $5`,
      [
        recipient.employeeId,
        recipient.customerUserId,
        query.unread_only ?? null,
        cursor?.instant ?? null,
        query.limit,
        cursor?.id ?? null,
      ],
    );

    const unread = await database.query<{ count: string }>(
      `select count(*)::text as count
         from public.notification_deliveries d
        where d.channel = 'in_app' and d.read_at is null and not d.test_mode
          and ($1::uuid is not null and d.recipient_employee_id = $1::uuid
               or $2::uuid is not null and d.recipient_customer_user_id = $2::uuid)`,
      [recipient.employeeId, recipient.customerUserId],
    );

    const last = rows[rows.length - 1];
    const nextCursor =
      rows.length === query.limit && last !== undefined
        ? await nextInstantCursor(
            database,
            { table: 'public.notification_deliveries', column: 'created_at' },
            last.id,
          )
        : null;

    return {
      status: 200,
      body: {
        success: true,
        data: {
          items: rows.map(serialiseNotification),
          // The badge. Counted over the whole inbox rather than over the page,
          // which is the only count a client could use for one.
          unread_count: Number(unread[0]?.count ?? '0'),
        },
        meta: { ...meta, next_cursor: nextCursor },
      },
    };
  },
};

export const markNotificationReadRoute: RouteDefinition<never, never> = {
  method: 'POST',
  pattern: '/notifications/:id/read',
  /*
   * No idempotency key. Section 5 requires one where a retry would create a
   * second financial or business-critical record; this statement sets a
   * timestamp once and leaves it alone afterwards, so a retry is already the
   * same request twice with the same result.
   */
  handle: async ({ context, database, params, meta }) => {
    const recipient = recipientOf(context);

    const rows = await database.query<{ id: string; read_at: Date }>(
      `update public.notification_deliveries
          set read_at = coalesce(read_at, now())
        where id = $1 and channel = 'in_app' and not test_mode
          and ($2::uuid is not null and recipient_employee_id = $2::uuid
               or $3::uuid is not null and recipient_customer_user_id = $3::uuid)
        returning id, read_at`,
      [params['id'], recipient.employeeId, recipient.customerUserId],
    );

    const updated = rows[0];
    if (updated === undefined) {
      // Somebody else's notification reads as one that does not exist.
      // Confirming it exists would disclose that a message went to a person
      // the caller has no business knowing about.
      throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'ההתראה לא נמצאה.');
    }

    return {
      status: 200,
      body: success({ id: updated.id, read_at: toIsoString(updated.read_at) }, meta),
    };
  },
};

/**
 * Marks several read at once: the ones chosen, or every unread one.
 *
 * Same statement as the single route, over a set: `read_at` is stamped once
 * and never moves, only the caller's own in-app deliveries are touched, and an
 * id that is not theirs is not updated rather than refused — answering which
 * of a list exist would disclose the same thing the single route refuses to.
 * The count says how many were newly marked. No idempotency key, for the same
 * reason as the single route: a retry is the same request with the same result.
 */
export const markNotificationsReadRoute: RouteDefinition<MarkNotificationsReadInput, never> = {
  method: 'POST',
  pattern: '/notifications/read',
  bodySchema: markNotificationsReadSchema,
  handle: async ({ context, database, body, meta }) => {
    const recipient = recipientOf(context);

    const rows = await database.query<{ id: string }>(
      `update public.notification_deliveries
          set read_at = now()
        where channel = 'in_app' and read_at is null and not test_mode
          and ($1::uuid is not null and recipient_employee_id = $1::uuid
               or $2::uuid is not null and recipient_customer_user_id = $2::uuid)
          and ($3::boolean or id = any($4::uuid[]))
        returning id`,
      [recipient.employeeId, recipient.customerUserId, body.all_unread === true, body.ids ?? []],
    );

    return { status: 200, body: success({ marked: rows.length }, meta) };
  },
};

export const notificationRoutes = [
  listNotificationsRoute,
  markNotificationReadRoute,
  markNotificationsReadRoute,
  // The owner's view of the sink (release gates item 25).
  listNotificationSinkRoute,
];
