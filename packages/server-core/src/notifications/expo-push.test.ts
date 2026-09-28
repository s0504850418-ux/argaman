import { describe, expect, it } from 'vitest';

import { BUSINESS_EVENT_TYPES } from '@argaman/shared-types';
import type { BusinessEventType } from '@argaman/shared-types';

import { NoRegisteredDeviceError } from '../notification-service.ts';
import type { OutboundNotification } from '../notification-service.ts';
import { EXPO_PUSH_ENDPOINT, expoPushAdapter, pushRoutingFor } from './expo-push.ts';

/**
 * The Expo push adapter, against a recorded provider.
 *
 * What matters: no device means a retriable failure rather than a message
 * marked sent to nobody; every device gets the same message with the delivery
 * id inside it; a provider that rejects everything raises the reason and
 * nothing else — never a token, never the access token.
 */

const SECRET_TOKEN = 'ExponentPushToken[secret-device-token]';

function notification(
  tokens: readonly string[],
  eventType: BusinessEventType = 'sos_created',
): OutboundNotification {
  return {
    deliveryId: 'delivery-1',
    channel: 'push',
    eventType,
    recipient: { type: 'employee', id: 'emp-1', fullName: 'דנה', phone: null, email: null },
    title: 'קריאת חירום חדשה',
    body: 'מקרר לא מקרר',
    attempt: 1,
    deviceTokens: tokens,
  };
}

function providerAnswering(
  body: unknown,
  status = 200,
): { fetch: typeof fetch; calls: { url: string; init: RequestInit }[] } {
  const calls: { url: string; init: RequestInit }[] = [];
  const fake: typeof fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init: init ?? {} });
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  };
  return { fetch: fake, calls };
}

describe('expoPushAdapter', () => {
  it('refuses to send to nobody, so the delivery retries when a device appears', async () => {
    const provider = providerAnswering({ data: [] });
    const adapter = expoPushAdapter({ fetch: provider.fetch });

    await expect(adapter.send(notification([]))).rejects.toBeInstanceOf(NoRegisteredDeviceError);
    expect(provider.calls).toHaveLength(0);
  });

  it('sends one message per device with the delivery id as data, and keeps the ticket id', async () => {
    const provider = providerAnswering({
      data: [
        { status: 'ok', id: 'ticket-a' },
        { status: 'ok', id: 'ticket-b' },
      ],
    });
    const adapter = expoPushAdapter({ fetch: provider.fetch, accessToken: 'expo-access' });

    const result = await adapter.send(notification([SECRET_TOKEN, 'ExponentPushToken[two]']));

    expect(result).toEqual({ providerMessageId: 'ticket-a' });
    expect(provider.calls[0]!.url).toBe(EXPO_PUSH_ENDPOINT);
    const sent = JSON.parse(provider.calls[0]!.init.body as string) as {
      to: string;
      data: unknown;
    }[];
    expect(sent.map((message) => message.to)).toEqual([SECRET_TOKEN, 'ExponentPushToken[two]']);
    expect(sent[0]!.data).toEqual({ delivery_id: 'delivery-1', event_type: 'sos_created' });
    const headers = provider.calls[0]!.init.headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Bearer expo-access');
  });

  it('fails with the provider reason, and never a token, when every device is rejected', async () => {
    const provider = providerAnswering({
      data: [{ status: 'error', message: 'x', details: { error: 'DeviceNotRegistered' } }],
    });
    const adapter = expoPushAdapter({ fetch: provider.fetch, accessToken: 'expo-access' });

    const failure = await adapter
      .send(notification([SECRET_TOKEN]))
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    const message = (failure as Error).message;
    expect(message).toContain('DeviceNotRegistered');
    expect(message).not.toContain('secret-device-token');
    expect(message).not.toContain('expo-access');
  });

  it('sends an emergency on the sos channel at high priority, with sound', async () => {
    const provider = providerAnswering({ data: [{ status: 'ok', id: 'ticket-a' }] });
    const adapter = expoPushAdapter({ fetch: provider.fetch });

    await adapter.send(notification([SECRET_TOKEN], 'sos_reminder_due'));

    const sent = JSON.parse(provider.calls[0]!.init.body as string) as Record<string, unknown>[];
    expect(sent[0]).toMatchObject({ channelId: 'sos', priority: 'high', sound: 'default' });
  });

  it('sends anything else on the updates channel at the default priority, with sound', async () => {
    const provider = providerAnswering({ data: [{ status: 'ok', id: 'ticket-a' }] });
    const adapter = expoPushAdapter({ fetch: provider.fetch });

    await adapter.send(notification([SECRET_TOKEN], 'ticket_created'));

    const sent = JSON.parse(provider.calls[0]!.init.body as string) as Record<string, unknown>[];
    expect(sent[0]).toMatchObject({ channelId: 'updates', priority: 'default', sound: 'default' });
  });

  it('treats a non-2xx answer as a failed attempt, without the response body', async () => {
    const provider = providerAnswering({ errors: [{ message: 'nope ' + SECRET_TOKEN }] }, 503);
    const adapter = expoPushAdapter({ fetch: provider.fetch });

    const failure = await adapter
      .send(notification([SECRET_TOKEN]))
      .catch((error: unknown) => error);

    expect((failure as Error).message).toBe('the push provider answered 503');
  });
});

/**
 * Owner instruction, round 2a item 1 (2026-09-29): an emergency and its
 * reminders ring through the `sos` channel at high priority; everything else
 * is an update. Checked against every event type, so a new one lands on a
 * channel by decision rather than by accident.
 */
describe('pushRoutingFor', () => {
  const EMERGENCIES: readonly BusinessEventType[] = [
    'sos_created',
    'sos_escalated',
    'sos_reminder_due',
    'sos_manual_handling_required',
  ];

  it('routes the calls for help to sos, at high priority', () => {
    for (const eventType of EMERGENCIES) {
      expect(pushRoutingFor(eventType), eventType).toEqual({ channelId: 'sos', priority: 'high' });
    }
  });

  it('routes every other event to updates, at the default priority', () => {
    for (const eventType of BUSINESS_EVENT_TYPES.filter((type) => !EMERGENCIES.includes(type))) {
      expect(pushRoutingFor(eventType), eventType).toEqual({
        channelId: 'updates',
        priority: 'default',
      });
    }
  });
});
