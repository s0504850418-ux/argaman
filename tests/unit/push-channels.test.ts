import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { BUSINESS_EVENT_TYPES } from '@argaman/shared-types';
import { PUSH_CHANNEL_IDS, pushRoutingFor } from '@argaman/server-core';

import { PUSH_CHANNELS } from '../../packages/mobile-core/src/push.ts';

/**
 * Owner instruction, round 2a item 1 (2026-09-29): every push names an
 * Android channel, the app creates those channels, and neither side bypasses
 * the phone's silent mode.
 *
 * The server and the phone each hold their half, in packages that do not
 * depend on each other; this holds the halves together. A channel the server
 * names and the phone never created would reach an older expo-notifications'
 * fallback channel at best, and at worst — Expo's documented behaviour — not
 * be shown at all.
 */

const source = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');

describe('the push channels', () => {
  it('are the same two on the server and on the phone', () => {
    expect(PUSH_CHANNELS.map((channel) => channel.id).sort()).toEqual([...PUSH_CHANNEL_IDS].sort());
  });

  it('are only ever the ones the phone creates, whatever the event', () => {
    const created = new Set<string>(PUSH_CHANNELS.map((channel) => channel.id));
    for (const eventType of BUSINESS_EVENT_TYPES) {
      expect(created.has(pushRoutingFor(eventType).channelId), eventType).toBe(true);
    }
  });

  it('put an emergency on the loud channel', () => {
    const sos = PUSH_CHANNELS.find(
      (channel) => channel.id === pushRoutingFor('sos_created').channelId,
    );
    expect(sos?.importance).toBe('high');
  });
});

describe('the app', () => {
  const push = source('apps/mobile-app/src/lib/push.ts');
  const layout = source('apps/mobile-app/app/_layout.tsx');

  it('creates the channels before it asks for the permission or a token', () => {
    const channels = push.indexOf('await ensurePushChannels();');
    expect(channels).toBeGreaterThan(-1);
    expect(push.indexOf('settlePermission(explainFirst)')).toBeGreaterThan(channels);
    expect(push.indexOf('getExpoPushTokenAsync')).toBeGreaterThan(channels);
    expect(push).toContain('setNotificationChannelAsync(channel.id');
  });

  it('never bypasses Do Not Disturb', () => {
    expect(push).toContain('bypassDnd: false');
    expect(push).not.toMatch(/bypassDnd:\s*true/);
  });

  it('shows and sounds a notification that arrives while it is open', () => {
    expect(push).toContain('Notifications.setNotificationHandler(');
    expect(push).toMatch(/shouldPlaySound: true/);
    expect(push).toMatch(/shouldShowBanner: true/);
  });

  it('asks the phone only after its own explanation, in a ConfirmDialog', () => {
    // The phone's prompt is reached only through the explanation's answer.
    const explained = push.indexOf('await explainFirst()');
    expect(explained).toBeGreaterThan(-1);
    expect(push.indexOf('requestPermissionsAsync()')).toBeGreaterThan(explained);
    expect(push.match(/requestPermissionsAsync\(/g)).toHaveLength(1);
    expect(push).not.toContain('Alert.alert');
    expect(layout).toContain('<ConfirmDialog');
    expect(layout).toContain('PUSH_PERMISSION_EXPLANATION.message');
  });
});
