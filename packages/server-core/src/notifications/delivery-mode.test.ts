import { describe, expect, it } from 'vitest';

import {
  assertLiveDeliveryInProduction,
  notificationSinkAdapter,
  parseNotificationDeliveryMode,
} from './sink.ts';
import type { OutboundNotification } from '../notification-service.ts';

/**
 * NOTIFICATION_DELIVERY_MODE, read the way the `api` function reads it
 * (release gates item 25).
 *
 * The one property that matters beyond the two spellings: a value that is
 * neither fails closed, to the sink. The person who typed it meant to stop
 * the messages; a typo must never be why a customer's phone rang.
 */

describe('parseNotificationDeliveryMode', () => {
  it('is live when unset, empty or "live" — the behaviour before the switch existed', () => {
    for (const raw of [undefined, null, '', '   ', 'live', ' live ']) {
      expect(parseNotificationDeliveryMode(raw)).toEqual({ mode: 'live', recognised: true });
    }
  });

  it('is sink when "sink"', () => {
    expect(parseNotificationDeliveryMode('sink')).toEqual({ mode: 'sink', recognised: true });
  });

  it('fails closed to the sink on anything else, and says it did not recognise it', () => {
    for (const raw of ['Sink', 'SINK', 'snik', 'off', 'true', 'LIVE', 'production']) {
      expect(parseNotificationDeliveryMode(raw)).toEqual({ mode: 'sink', recognised: false });
    }
  });
});

describe('assertLiveDeliveryInProduction', () => {
  it('refuses a production environment whose mode resolved to sink', () => {
    expect(() =>
      assertLiveDeliveryInProduction({ environment: 'production', mode: 'sink' }),
    ).toThrow(/NOTIFICATION_DELIVERY_MODE=sink is refused in production/);
  });

  it('allows production when live, and allows sink everywhere but production', () => {
    expect(() =>
      assertLiveDeliveryInProduction({ environment: 'production', mode: 'live' }),
    ).not.toThrow();
    for (const environment of ['staging', 'development', null, undefined, 'unknown']) {
      expect(() => assertLiveDeliveryInProduction({ environment, mode: 'sink' })).not.toThrow();
    }
  });
});

describe('notificationSinkAdapter', () => {
  const notification: OutboundNotification = {
    deliveryId: 'delivery-1',
    channel: 'push',
    eventType: 'sos_created',
    recipient: { type: 'employee', id: 'emp-1', fullName: 'דנה', phone: null, email: null },
    title: 'קריאת חירום חדשה',
    body: 'מקרר לא מקרר',
    attempt: 2,
    deviceTokens: ['ExponentPushToken[secret-one]', 'ExponentPushToken[secret-two]'],
  };

  it('writes one row and hands back its id as the provider id, touching nothing else', async () => {
    const queries: { text: string; params: readonly unknown[] }[] = [];
    const adapter = notificationSinkAdapter(
      {
        query: <TRow>(text: string, params: readonly unknown[] = []) => {
          queries.push({ text, params });
          return Promise.resolve([{ id: 'sink-row' }] as TRow[]);
        },
      },
      'test_call',
    );

    await expect(adapter.send(notification)).resolves.toEqual({
      providerMessageId: 'sink:sink-row',
    });

    expect(queries).toHaveLength(1);
    expect(queries[0]!.text).toContain('insert into public.notification_sink');
    // The delivery, the attempt, how many devices, and why — never a token.
    expect(queries[0]!.params).toEqual(['delivery-1', 2, 2, 'test_call']);
    expect(JSON.stringify(queries[0]!.params)).not.toContain('secret');
  });

  it('fails the attempt, rather than pretending, when the delivery is not there', async () => {
    const adapter = notificationSinkAdapter(
      { query: <TRow>() => Promise.resolve([] as TRow[]) },
      'environment',
    );

    await expect(adapter.send(notification)).rejects.toThrow(/not found/);
  });
});
