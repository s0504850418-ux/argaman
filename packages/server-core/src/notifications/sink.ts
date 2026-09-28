import type { SqlExecutor } from '../database.ts';
import type { NotificationChannelAdapter, OutboundNotification } from '../notification-service.ts';

/**
 * Where external deliveries go (release gates item 25, 2026-09-27).
 *
 *   * `live` — to the channel's adapter, as they always did;
 *   * `sink` — every external channel (push, WhatsApp, SMS, e-mail) to the
 *     sink, whether or not an adapter is registered for it. For Staging and
 *     QA. The in-app channel is not external: its row is the inbox itself,
 *     and it keeps going through its adapter.
 *
 * Whatever the mode, a delivery that belongs to a test SOS call
 * (`notification_deliveries.test_mode`) goes to the sink on every channel,
 * in-app included.
 */
export const NOTIFICATION_DELIVERY_MODES = ['live', 'sink'] as const;
export type NotificationDeliveryMode = (typeof NOTIFICATION_DELIVERY_MODES)[number];

/** Why a delivery went to the sink rather than to a provider. */
export type NotificationSinkReason = 'environment' | 'test_call';

/**
 * Reads `NOTIFICATION_DELIVERY_MODE`.
 *
 * Unset or empty is `live`, which is what every deployment did before the
 * switch existed. Anything that is not exactly `live` or `sink` fails closed,
 * to `sink`: a person who typed `Sink` or `snik` meant to stop the messages,
 * and a typo must never be the reason a customer's phone rang. `recognised`
 * is false then, so the function can say so once at start-up.
 */
export function parseNotificationDeliveryMode(raw: string | null | undefined): {
  mode: NotificationDeliveryMode;
  recognised: boolean;
} {
  const value = (raw ?? '').trim();
  if (value === '' || value === 'live') return { mode: 'live', recognised: true };
  if (value === 'sink') return { mode: 'sink', recognised: true };
  return { mode: 'sink', recognised: false };
}

/**
 * Refuses to start rather than start silent.
 *
 * `NOTIFICATION_DELIVERY_MODE` is a hand-set Edge Function secret
 * (`docs/OPERATIONS.md` §1) with no other guard, so nothing stops the value
 * recommended for Staging from being copied onto the Production project by
 * mistake. There, sink would not fail loudly — every WhatsApp, SMS, e-mail
 * and push delivery would simply stop reaching customers while the API kept
 * answering 200. Night round 2026-09-28 closes that: the function that reads
 * the mode at start-up calls this right after, and a production deployment
 * with the sink never finishes booting.
 */
export function assertLiveDeliveryInProduction(input: {
  environment: string | null | undefined;
  mode: NotificationDeliveryMode;
}): void {
  if (input.environment === 'production' && input.mode === 'sink') {
    throw new Error(
      'NOTIFICATION_DELIVERY_MODE=sink is refused in production: every WhatsApp, SMS, ' +
        'e-mail and push delivery would silently stop reaching customers. Remove the ' +
        'secret, or set it to "live".',
    );
  }
}

/**
 * The sink: records what would have been sent, and sends nothing.
 *
 * It holds no provider and imports none — there is no network call in this
 * function to forget to disable. The row copies the delivery as it stands
 * (event, channel, recipient, title and body) plus the attempt and, for push,
 * how many devices the message would have reached; never a token.
 *
 * Idempotent per attempt, like a provider given the delivery id as its key: a
 * crash between recording and marking the delivery sent leaves the row, and
 * the retry of that same attempt finds it rather than writing a second one.
 */
export function notificationSinkAdapter(
  sql: SqlExecutor,
  reason: NotificationSinkReason,
): NotificationChannelAdapter {
  return {
    send: async (notification: OutboundNotification) => {
      const rows = await sql.query<{ id: string }>(
        `with recorded as (
           insert into public.notification_sink
             (notification_delivery_id, business_event_id, event_type, related_entity_type,
              related_entity_id, channel, recipient_type, recipient_employee_id,
              recipient_customer_user_id, title, body, attempt, device_count, reason)
           select d.id, d.business_event_id, e.event_type, e.related_entity_type,
                  e.related_entity_id, d.channel, d.recipient_type, d.recipient_employee_id,
                  d.recipient_customer_user_id, d.title, d.body, $2, $3, $4
             from public.notification_deliveries d
             join public.business_events e on e.id = d.business_event_id
            where d.id = $1
           on conflict (notification_delivery_id, attempt) do nothing
           returning id
         )
         select id from recorded
         union all
         select id from public.notification_sink
          where notification_delivery_id = $1 and attempt = $2
            and not exists (select 1 from recorded)`,
        [notification.deliveryId, notification.attempt, notification.deviceTokens.length, reason],
      );
      const id = rows[0]?.id;
      if (id === undefined) throw new Error('the delivery to record in the sink was not found');
      return { providerMessageId: `sink:${id}` };
    },
  };
}
