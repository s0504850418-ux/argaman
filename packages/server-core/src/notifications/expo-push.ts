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

export function expoPushAdapter(options: ExpoPushOptions = {}): NotificationChannelAdapter {
  const endpoint = options.endpoint ?? EXPO_PUSH_ENDPOINT;
  const doFetch = options.fetch ?? globalThis.fetch;

  return {
    send: async (notification: OutboundNotification) => {
      if (notification.deviceTokens.length === 0) throw new NoRegisteredDeviceError();

      const messages = notification.deviceTokens.map((token) => ({
        to: token,
        title: notification.title,
        body: notification.body,
        sound: 'default',
        priority: 'high',
        channelId: 'default',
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
