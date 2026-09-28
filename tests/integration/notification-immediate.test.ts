import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { expoPushAdapter, inAppAdapter } from '@argaman/server-core';

import { createTestApi, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  assignVisit,
  createCustomer,
  createCustomerUser,
  createEmployee,
  createSite,
  createSitePlan,
  createVisit,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * Owner instruction, round 2a item 1 (2026-09-29): a push goes out within
 * seconds of the act that queued it, not at the next five-minute run of the
 * delivery job — and an emergency rings through the `sos` channel at high
 * priority.
 *
 * The API here is wired the way the Edge Function is: the router's
 * `notificationsQueued` hook kicks a dispatch with the real Expo adapter, and
 * the one thing standing in for Expo is its `fetch`, which answers every
 * message with an accepted ticket and records what it was sent. Nothing in
 * these tests dispatches by hand: a delivery that reaches `sent` got there
 * because the request that queued it started the send.
 */

const IMMEDIATE_BUDGET_MS = 5_000;
// Thursday 10 September 2026, 09:00 in Jerusalem: inside the service window.
const NOW = new Date('2026-09-10T06:00:00.000Z');

interface ExpoMessage {
  to: string;
  title: string;
  channelId: string;
  priority: string;
  sound: string;
  data: { delivery_id: string; event_type: string };
}

/** Expo's push endpoint, answered in-process: every message accepted. */
function fakeExpo(): { fetch: typeof fetch; messages: ExpoMessage[] } {
  const messages: ExpoMessage[] = [];
  return {
    messages,
    fetch: (_input, init) => {
      const sent = JSON.parse(typeof init?.body === 'string' ? init.body : '[]') as ExpoMessage[];
      messages.push(...sent);
      return Promise.resolve(
        new Response(
          // Ticket ids are unique; the delivery table holds them to it.
          JSON.stringify({ data: sent.map(() => ({ status: 'ok', id: randomUUID() })) }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    },
  };
}

let pool: Pool;
let api: TestApi;
let expo: ReturnType<typeof fakeExpo>;

let owner: { employeeId: string; authUserId: string };
let senior: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let siteId: string;
let seniorToken: string;

interface PushRow {
  status: string;
  sent_at: Date | null;
  provider_message_id: string | null;
  test_mode: boolean;
}

/** The push delivery of one call's event to one person, as the database has it now. */
async function pushDeliveryOf(sosId: string, employeeId: string): Promise<PushRow | null> {
  const { rows } = await pool.query<PushRow>(
    `select d.status::text as status, d.sent_at, d.provider_message_id, d.test_mode
       from public.notification_deliveries d
       join public.business_events e on e.id = d.business_event_id
      where e.related_entity_type = 'sos_requests' and e.related_entity_id = $1
        and d.channel = 'push' and d.recipient_employee_id = $2`,
    [sosId, employeeId],
  );
  return rows[0] ?? null;
}

/**
 * Polls until the delivery is `sent`, and says how long that took from
 * `since`. Gives up well past the budget, so a failure reports the state the
 * row was left in rather than a timeout.
 */
async function waitUntilSent(
  sosId: string,
  employeeId: string,
  since: number,
): Promise<{ row: PushRow | null; elapsedMs: number }> {
  const giveUpAt = since + IMMEDIATE_BUDGET_MS * 2;
  for (;;) {
    const row = await pushDeliveryOf(sosId, employeeId);
    const elapsedMs = performance.now() - since;
    if (row?.status === 'sent' || performance.now() > giveUpAt) return { row, elapsedMs };
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function openSos(as: string, body: Record<string, unknown> = {}, idempotencyKey?: string) {
  return api.post(
    '/sos',
    { site_id: siteId, description: 'המקרר בסניף הפסיק לקרר', ...body },
    { as, now: NOW, ...(idempotencyKey === undefined ? {} : { idempotencyKey }) },
  );
}

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
  owner = await createEmployee(pool, 'owner_admin', { fullName: 'מנהל' });
  senior = await createEmployee(pool, 'senior_technician', { fullName: 'בכיר' });
  technician = await createEmployee(pool, 'technician', { fullName: 'טכנאי' });
  const customerId = await createCustomer(pool, 'מאפייה');
  siteId = await createSite(pool, customerId, 'סניף');
  const planId = await createSitePlan(pool, siteId, owner.employeeId);
  // The site's regular technician, so a call is routed to them; the senior
  // hears every call regardless (the SOS broadcast).
  const visitId = await createVisit(pool, siteId, planId, { scheduledDate: '2026-09-08' });
  await assignVisit(pool, visitId, technician.employeeId);
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');

  expo = fakeExpo();
  api = createTestApi(pool, {
    immediateDispatch: {
      adapters: { in_app: inAppAdapter, push: expoPushAdapter({ fetch: expo.fetch }) },
      mode: 'live',
    },
  });

  // The senior's phone registers the way the app does.
  seniorToken = `ExponentPushToken[${randomUUID()}]`;
  expectData(
    await api.post(
      '/device-tokens',
      { token: seniorToken, platform: 'android', device_name: 'Pixel' },
      { as: senior.authUserId },
    ),
  );
});

afterEach(async () => {
  // No background send may outlive the test into the next one's truncate.
  await api.dispatch.idle();
});

describe('a push, immediately', () => {
  it('sends an SOS push within five seconds of the call being opened, on the sos channel at high priority', async () => {
    const openedAt = performance.now();
    const created = expectData<{ id: string }>(await openSos(accountOwner.authUserId));

    const { row, elapsedMs } = await waitUntilSent(created.id, senior.employeeId, openedAt);

    expect(row?.status, `still ${String(row?.status)} after ${String(elapsedMs)} ms`).toBe('sent');
    expect(elapsedMs).toBeLessThan(IMMEDIATE_BUDGET_MS);
    expect(row?.provider_message_id).not.toBeNull();

    // What reached Expo for the senior's phone: the emergency channel, high
    // priority, the default sound.
    const toSenior = expo.messages.filter((message) => message.to === seniorToken);
    expect(toSenior).toHaveLength(1);
    expect(toSenior[0]).toMatchObject({
      channelId: 'sos',
      priority: 'high',
      sound: 'default',
      title: 'קריאת חירום חדשה',
      data: { event_type: 'sos_created' },
    });

    await api.dispatch.idle();
    expect(api.dispatch.failures).toEqual([]);
  });

  it('kicks only for a request that queued deliveries, and not again for its replay', async () => {
    // Registering the phone above was a write that told nobody anything.
    expect(api.dispatch.kicks).toBe(0);

    const key = randomUUID();
    const first = await openSos(accountOwner.authUserId, {}, key);
    expect(first.status).toBe(201);
    expect(api.dispatch.kicks).toBe(1);

    // The phone on a failing network sends the same call again: the stored
    // answer is replayed, nothing is queued, and nothing is kicked.
    const replay = await openSos(accountOwner.authUserId, {}, key);
    expect((replay.body as { meta: { replayed?: boolean } }).meta.replayed).toBe(true);
    expect(api.dispatch.kicks).toBe(1);

    // A read never kicks.
    await api.get('/device-tokens', { as: senior.authUserId });
    expect(api.dispatch.kicks).toBe(1);

    await api.dispatch.idle();
    const created = expectData<{ id: string }>(first);
    expect((await pushDeliveryOf(created.id, senior.employeeId))?.status).toBe('sent');
    expect(expo.messages.filter((message) => message.to === seniorToken)).toHaveLength(1);
  });

  it('routes a test call to the sink at once, and Expo hears nothing', async () => {
    const openedAt = performance.now();
    const created = expectData<{ id: string; test_mode: boolean }>(
      await openSos(owner.authUserId, { test_mode: true, description: 'תרגיל' }),
    );
    expect(created.test_mode).toBe(true);

    const { row, elapsedMs } = await waitUntilSent(created.id, senior.employeeId, openedAt);
    expect(row).toMatchObject({ status: 'sent', test_mode: true });
    expect(elapsedMs).toBeLessThan(IMMEDIATE_BUDGET_MS);

    await api.dispatch.idle();
    expect(expo.messages).toHaveLength(0);
    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.notification_sink
        where channel = 'push' and recipient_employee_id = $1 and reason = 'test_call'`,
      [senior.employeeId],
    );
    expect(Number(rows[0]!.count)).toBe(1);
  });
});
