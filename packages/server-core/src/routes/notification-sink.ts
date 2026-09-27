import { listNotificationSinkQuerySchema } from '@argaman/shared-validation';
import type { ListNotificationSinkQuery } from '@argaman/shared-validation';

import { assertAuthorized } from '../authorization.ts';
import { decodeInstantCursor, nextInstantCursor, toIsoString } from '../pagination.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * The sink, read back (release gates item 25, 2026-09-27).
 *
 * Every delivery the dispatcher routed away from a provider — because the
 * environment runs NOTIFICATION_DELIVERY_MODE=sink, or because it belongs to a
 * test SOS call — is one row of `notification_sink`: the event, the channel,
 * the person it was for, the title and body, the attempt and when. This is
 * the owner's way to see that a drill reached the people it should have,
 * without it having reached them.
 *
 * Authorised as `audit_log` (R), owner_admin alone. PERMISSION_MATRIX.md has
 * no row for the sink; `audit_log` is the nearest one — a system record of
 * what happened, read by management and nobody else — and mirroring it keeps
 * the sink no wider than the journal it resembles. The table itself has RLS on
 * and no policy: no client can read it directly.
 */

interface SinkRow {
  id: string;
  notification_delivery_id: string;
  event_type: string;
  related_entity_type: string;
  related_entity_id: string;
  channel: string;
  recipient_type: 'employee' | 'customer_user';
  recipient_employee_id: string | null;
  recipient_customer_user_id: string | null;
  recipient_name: string | null;
  title: string;
  body: string;
  attempt: number;
  device_count: number;
  reason: 'environment' | 'test_call';
  recorded_at: Date;
}

export const listNotificationSinkRoute: RouteDefinition<never, ListNotificationSinkQuery> = {
  method: 'GET',
  pattern: '/notification-sink',
  querySchema: listNotificationSinkQuerySchema,
  handle: async ({ context, database, query, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'audit_log',
      action: 'read',
    });

    // (instant, id), like every newest-first list (pagination.ts): a dispatch
    // run records its batch within milliseconds, and an instant-only cursor
    // skipped the rows that shared the boundary's millisecond.
    const cursor = decodeInstantCursor(query.cursor);
    const rows = await database.query<SinkRow>(
      `select s.id, s.notification_delivery_id, s.event_type, s.related_entity_type,
              s.related_entity_id, s.channel::text as channel,
              s.recipient_type::text as recipient_type, s.recipient_employee_id,
              s.recipient_customer_user_id,
              coalesce(e.full_name, cu.full_name) as recipient_name,
              s.title, s.body, s.attempt, s.device_count, s.reason, s.recorded_at
         from public.notification_sink s
         left join public.employees e on e.id = s.recipient_employee_id
         left join public.customer_users cu on cu.id = s.recipient_customer_user_id
        where ($1::uuid is null or s.related_entity_id = $1::uuid)
          and ($2::text is null or s.reason = $2::text)
          and ($3::timestamptz is null or (s.recorded_at, s.id) < ($3::timestamptz, $5::uuid))
        order by s.recorded_at desc, s.id desc
        limit $4`,
      [
        query.related_entity_id ?? null,
        query.reason ?? null,
        cursor?.instant ?? null,
        query.limit,
        cursor?.id ?? null,
      ],
    );

    const last = rows[rows.length - 1];
    const nextCursor =
      rows.length === query.limit && last !== undefined
        ? await nextInstantCursor(
            database,
            { table: 'public.notification_sink', column: 'recorded_at' },
            last.id,
          )
        : null;

    return {
      status: 200,
      body: {
        success: true,
        data: {
          items: rows.map((row) => ({
            id: row.id,
            notification_delivery_id: row.notification_delivery_id,
            event_type: row.event_type,
            related_entity_type: row.related_entity_type,
            related_entity_id: row.related_entity_id,
            channel: row.channel,
            recipient_type: row.recipient_type,
            recipient_employee_id: row.recipient_employee_id,
            recipient_customer_user_id: row.recipient_customer_user_id,
            recipient_name: row.recipient_name,
            title: row.title,
            body: row.body,
            attempt: row.attempt,
            device_count: row.device_count,
            reason: row.reason,
            recorded_at: toIsoString(row.recorded_at),
          })),
        },
        meta: { ...meta, next_cursor: nextCursor },
      },
    };
  },
};
