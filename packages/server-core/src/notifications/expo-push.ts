import type { BusinessEventType } from '@argaman/shared-types';

import { NoRegisteredDeviceError } from '../notification-service.ts';
import type { NotificationChannelAdapter, OutboundNotification } from '../notification-service.ts';

/**
 * The push channel, through Expo's push service.
 *
 * Expo forwards to FCM and APNs with the credentials held in the Expo project
 * (never in this repository, `DECISIONS.md` section 9), so this adapter holds
 * nothing but an optional access token for Expo itself. The device tokens
 * arrive on the notification, read at send time from the server-owned
 * registry (`device-tokens.ts`), so a handset that was revoked between the
 * message being queued and this attempt is simply not on the list.
 *
 * What is never in an error message: a token, the access token, or a URL with
 * either in it. `failure_reason` is read by people.
 */

export const EXPO_PUSH_ENDPOINT = 'https://exp.host/--/api/v2/push/send';

export interface ExpoPushOptions {
  /** Optional. Expo accepts unauthenticated sends; a token enables enhanced security on the project. */
  accessToken?: string | null;
  endpoint?: string;
  fetch?: typeof fetch;
}

interface ExpoTicket {
  status: 'ok' | 'error';
  id?: string;
  message?: string;
  details?: { error?: string };
}

/**
 * The Android notification channels the app creates at start-up
 * (apps/mobile-app/src/lib/push.ts, from `@argaman/mobile-core`'s
 * `PUSH_CHANNELS`). A push names one of them, and the phone's channel settings
 * decide how it sounds. `tests/unit/push-channels.test.ts` holds the two lists
 * to each other.
 */
export const PUSH_CHANNEL_IDS = ['sos', 'updates'] as const;
export type PushChannelId = (typeof PUSH_CHANNEL_IDS)[number];

export interface PushRouting {
  channelId: PushChannelId;
  /**
   * Expo's delivery priority. `high` is FCM high priority, which may wake a
   * phone in Doze at once. `default` is FCM normal priority on Android and
   * APNs' immediate priority on iOS (Expo's own mapping) — what every message
   * had on an iPhone before this, so nothing there changes. Expo's `normal`
   * was not used: on iOS it is APNs priority 5, which Apple may throttle.
   */
  priority: 'high' | 'default';
}

/**
 * The events that call somebody out to an emergency: a new call (and one
 * handed to a technician by hand, which is recorded as `sos_created` too), an
 * escalation, a reminder that nobody has taken it, and the notice to
 * management that the reminders have stopped. Those are the SOS events that
 * queue deliveries today; the rest of the call's life (claimed, en route,
 * resolved) tells nobody anything urgent.
 */
const SOS_PUSH_EVENTS: ReadonlySet<BusinessEventType> = new Set<BusinessEventType>([
  'sos_created',
  'sos_escalated',
  'sos_reminder_due',
  'sos_manual_handling_required',
]);

/**
 * Which channel a push goes to, and how urgently the provider carries it
 * (owner instruction, round 2a item 1, 2026-09-29).
 *
 * An emergency goes to `sos` — "קריאות חירום", high importance, sound and
 * vibration — at high priority. Everything else goes to `updates` —
 * "עדכונים", default importance and sound — at the default priority. Neither
 * channel bypasses Do Not Disturb: the phone's silent mode is the person's
 * decision, and an emergency is heard only when the phone is allowed to ring.
 */
export function pushRoutingFor(eventType: BusinessEventType): PushRouting {
  return SOS_PUSH_EVENTS.has(eventType)
    ? { channelId: 'sos', priority: 'high' }
    : { channelId: 'updates', priority: 'default' };
}

export function expoPushAdapter(options: ExpoPushOptions = {}): NotificationChannelAdapter {
  const endpoint = options.endpoint ?? EXPO_PUSH_ENDPOINT;
  const doFetch = options.fetch ?? globalThis.fetch;

  return {
    send: async (notification: OutboundNotification) => {
      if (notification.deviceTokens.length === 0) throw new NoRegisteredDeviceError();

      const routing = pushRoutingFor(notification.eventType);
      const messages = notification.deviceTokens.map((token) => ({
        to: token,
        title: notification.title,
        body: notification.body,
        // iOS reads this; on Android the channel's own sound plays.
        sound: 'default',
        priority: routing.priority,
        channelId: routing.channelId,
        data: { delivery_id: notification.deliveryId, event_type: notification.eventType },
      }));

      const headers: Record<string, string> = {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      };
      if (options.accessToken) headers['Authorization'] = `Bearer ${options.accessToken}`;

      const response = await doFetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(messages),
      });

      if (!response.ok) {
        throw new Error(`the push provider answered ${String(response.status)}`);
      }

      const parsed = (await response.json()) as { data?: ExpoTicket[] | ExpoTicket };
      const tickets = Array.isArray(parsed.data)
        ? parsed.data
        : parsed.data === undefined
          ? []
          : [parsed.data];

      const accepted = tickets.filter((ticket) => ticket.status === 'ok');
      if (accepted.length === 0) {
        const reasons = [...new Set(tickets.map((ticket) => ticket.details?.error ?? 'rejected'))];
        throw new Error(`the push provider rejected every device: ${reasons.join(', ')}`);
      }

      return { providerMessageId: accepted[0]?.id ?? null };
    },
  };
}
