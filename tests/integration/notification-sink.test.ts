import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import {
  dispatchNotifications,
  expoPushAdapter,
  inAppAdapter,
  sweepSosReminders,
} from '@argaman/server-core';
import type {
  ChannelSendResult,
  NotificationAdapters,
  NotificationChannelAdapter,
  NotificationDeliveryMode,
  OutboundNotification,
} from '@argaman/server-core';
import type { NotificationChannel } from '@argaman/shared-types';

import { createTestApi, errorCode, expectData, pgDatabase } from '../helpers/api.ts';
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
import { asAuthUser, canReadAny } from '../helpers/rls.ts';

/**
 * Release gates item 25: an isolated notification destination, and the SOS
 * test call.
 *
 * The property under test is one sentence from the owner: the SOS alert path
 * can be exercised whole without any risk of a real notification reaching a
 * customer, a technician or management. Two switches, one destination:
 *
 *   * NOTIFICATION_DELIVERY_MODE=sink — every external channel of every
 *     delivery goes to `notification_sink`;
 *   * a test call (`test_mode` at creation) — every delivery of that call, on
 *     every channel, in-app included, goes to the sink, even when the
 *     environment is live.
 *
 * "Never reached a provider" is proved the strict way: the real Expo adapter
 * is wired with a spy standing in for `fetch`, the one call through which a
 * push leaves this system, and the spy must not see a single message of the
 * sunk deliveries. "The sink holds exactly what the live path would have
 * made" is proved by a twin: the same deliveries routed live to recording
 * providers, compared recipient by recipient.
 */

interface SpiedFetch {
  fetch: typeof fetch;
  /** Every message body the Expo adapter tried to send, flattened. */
  messages: { to: string; data: { delivery_id: string; event_type: string } }[];
  calls: number;
}

function spiedFetch(): SpiedFetch {
  const spy: SpiedFetch = {
    messages: [],
    calls: 0,
    fetch: (_input, init) => {
      spy.calls += 1;
      // The adapter always sends a JSON string body.
      const body = typeof init?.body === 'string' ? init.body : '[]';
      const sent = JSON.parse(body) as SpiedFetch['messages'];
      spy.messages.push(...sent);
      return Promise.resolve(
        new Response(
          // Expo's ticket ids are unique, and the delivery table holds them to it.
          JSON.stringify({ data: sent.map(() => ({ status: 'ok', id: randomUUID() })) }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    },
  };
  return spy;
}

function recordingAdapter(
  result: ChannelSendResult = {},
): NotificationChannelAdapter & { sent: OutboundNotification[] } {
  const sent: OutboundNotification[] = [];
  return {
    sent,
    send: (notification) => {
      sent.push(notification);
      return Promise.resolve(result);
    },
  };
}

interface SinkRow {
  notification_delivery_id: string;
  event_type: string;
  related_entity_id: string;
  channel: NotificationChannel;
  recipient_employee_id: string | null;
  recipient_customer_user_id: string | null;
  title: string;
  attempt: number;
  device_count: number;
  reason: string;
}

let pool: Pool;
let api: TestApi;

let owner: { employeeId: string; authUserId: string };
let office: { employeeId: string; authUserId: string };
let senior: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let bystander: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let siteId: string;

// Thursday 10 September 2026, 09:00 in Jerusalem: inside the default window,
// so the reminder sweep sends.
const NOW = new Date('2026-09-10T06:00:00.000Z');
const minutesAfter = (base: Date, minutes: number) => new Date(base.getTime() + minutes * 60_000);

function dispatch(adapters: NotificationAdapters, mode: NotificationDeliveryMode, at = NOW) {
  return dispatchNotifications(pgDatabase(pool), { adapters, mode, now: at, batchSize: 500 });
}

async function registerDevice(owner: { employeeId?: string; customerUserId?: string }) {
  await pool.query(
    `insert into public.device_tokens
       (owner_type, owner_employee_id, owner_customer_user_id, platform, token)
     values ($1::public.actor_type, $2, $3, 'android', $4)`,
    [
      owner.customerUserId === undefined ? 'employee' : 'customer_user',
      owner.employeeId ?? null,
      owner.customerUserId ?? null,
      `ExponentPushToken[${randomUUID()}]`,
    ],
  );
}

async function sinkRows(where = 'true', params: unknown[] = []): Promise<SinkRow[]> {
  const { rows } = await pool.query<SinkRow>(
    `select notification_delivery_id, event_type, related_entity_id, channel::text as channel,
            recipient_employee_id, recipient_customer_user_id, title, attempt, device_count, reason
       from public.notification_sink where ${where}
      order by recorded_at, id`,
    params,
  );
  return rows;
}

async function deliveriesOfCall(sosId: string) {
  const { rows } = await pool.query<{
    id: string;
    event_type: string;
    channel: NotificationChannel;
    recipient_employee_id: string;
    status: string;
    provider_message_id: string | null;
    test_mode: boolean;
    title: string;
  }>(
    `select d.id, e.event_type, d.channel::text as channel, d.recipient_employee_id,
            d.status::text as status, d.provider_message_id, d.test_mode, d.title
       from public.notification_deliveries d
       join public.business_events e on e.id = d.business_event_id
      where e.related_entity_type = 'sos_requests' and e.related_entity_id = $1
      order by d.created_at, d.id`,
    [sosId],
  );
  return rows;
}

/** A multiset key, so "the same deliveries" is compared exactly, not as a set. */
const keyOf = (row: { event_type: string; channel: string; recipient: string }) =>
  `${row.event_type}|${row.channel}|${row.recipient}`;

async function openCall(as: string, testMode: boolean, description: string) {
  return expectData<{ id: string; test_mode: boolean }>(
    await api.post(
      '/sos',
      { site_id: siteId, description, ...(testMode ? { test_mode: true } : {}) },
      { as, now: NOW },
    ),
  );
}

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
  owner = await createEmployee(pool, 'owner_admin', { fullName: 'מנהל' });
  office = await createEmployee(pool, 'office_staff', { fullName: 'משרד' });
  senior = await createEmployee(pool, 'senior_technician', { fullName: 'בכיר' });
  technician = await createEmployee(pool, 'technician', { fullName: 'טכנאי' });
  bystander = await createEmployee(pool, 'technician', { fullName: 'טכנאי אחר' });
  const customerId = await createCustomer(pool, 'מאפייה');
  siteId = await createSite(pool, customerId, 'סניף');
  const planId = await createSitePlan(pool, siteId, owner.employeeId);
  // The site's regular technician, so a call is routed to them.
  const visitId = await createVisit(pool, siteId, planId, { scheduledDate: '2026-09-08' });
  await assignVisit(pool, visitId, technician.employeeId);
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');

  // Every person has a handset, so a live push would genuinely leave.
  for (const person of [owner, office, senior, technician, bystander]) {
    await registerDevice({ employeeId: person.employeeId });
  }
  await registerDevice({ customerUserId: accountOwner.customerUserId });
});

describe('NOTIFICATION_DELIVERY_MODE=sink', () => {
  async function queueEveryChannel(): Promise<string[]> {
    const event = await pool.query<{ id: string }>(
      `insert into public.business_events (event_type, related_entity_type, related_entity_id, site_id)
       values ('technician_en_route', 'visits', gen_random_uuid(), $1) returning id`,
      [siteId],
    );
    const ids: string[] = [];
    for (const recipient of [
      { type: 'employee', employee: technician.employeeId, customer: null },
      { type: 'customer_user', employee: null, customer: accountOwner.customerUserId },
    ]) {
      for (const channel of ['in_app', 'push', 'whatsapp', 'sms', 'email']) {
        const { rows } = await pool.query<{ id: string }>(
          `insert into public.notification_deliveries
             (business_event_id, recipient_type, recipient_employee_id,
              recipient_customer_user_id, channel, title, body)
           values ($1, $2, $3, $4, $5::public.notification_channel, 'הטכנאי בדרך', 'יגיע בעוד שעה')
           returning id`,
          [event.rows[0]!.id, recipient.type, recipient.employee, recipient.customer, channel],
        );
        ids.push(rows[0]!.id);
      }
    }
    return ids;
  }

  it('records every external delivery in the sink and never calls a provider', async () => {
    const ids = await queueEveryChannel();
    const spy = spiedFetch();
    const whatsapp = recordingAdapter();
    const sms = recordingAdapter();
    const email = recordingAdapter();

    const summary = await dispatch(
      {
        in_app: inAppAdapter,
        push: expoPushAdapter({ fetch: spy.fetch }),
        whatsapp,
        sms,
        email,
      },
      'sink',
    );

    // Not one byte towards Expo, not one message to any other provider.
    expect(spy.calls).toBe(0);
    expect(whatsapp.sent).toHaveLength(0);
    expect(sms.sent).toHaveLength(0);
    expect(email.sent).toHaveLength(0);

    // Four external channels for each of two people.
    const sunk = await sinkRows();
    expect(sunk).toHaveLength(8);
    expect(new Set(sunk.map((row) => row.reason))).toEqual(new Set(['environment']));
    expect(sunk.every((row) => row.attempt === 1)).toBe(true);
    expect(sunk.map((row) => row.channel).sort()).toEqual(
      ['email', 'email', 'push', 'push', 'sms', 'sms', 'whatsapp', 'whatsapp'].sort(),
    );
    // The push rows say how many handsets it would have reached, never which.
    expect(sunk.filter((row) => row.channel === 'push').map((row) => row.device_count)).toEqual([
      1, 1,
    ]);
    expect(summary).toMatchObject({ mode: 'sink', attempted: 10, sent: 10, sunk: 8, failed: 0 });

    // In-app is not external: its row is the inbox, and it still arrives.
    const { rows } = await pool.query<{
      channel: string;
      status: string;
      provider_message_id: string | null;
    }>(
      `select channel::text as channel, status::text as status, provider_message_id
         from public.notification_deliveries where id = any($1::uuid[])`,
      [ids],
    );
    for (const row of rows) {
      if (row.channel === 'in_app') {
        expect(row.status).toBe('delivered');
      } else {
        expect(row.status).toBe('sent');
        expect(row.provider_message_id).toMatch(/^sink:[0-9a-f-]{36}$/);
      }
    }
  });

  it('holds exactly the deliveries the live path makes, recipient by recipient', async () => {
    // The sunk world.
    await queueEveryChannel();
    await dispatch(
      { in_app: inAppAdapter, push: expoPushAdapter({ fetch: spiedFetch().fetch }) },
      'sink',
    );
    const sunk = await sinkRows();

    // The live twin: the same deliveries, to fake providers on every channel.
    await queueEveryChannel();
    const providers = {
      push: recordingAdapter(),
      whatsapp: recordingAdapter(),
      sms: recordingAdapter(),
      email: recordingAdapter(),
    };
    await dispatch({ in_app: inAppAdapter, ...providers }, 'live');
    const live = Object.values(providers).flatMap((adapter) => adapter.sent);

    expect(
      sunk
        .map((row) =>
          keyOf({
            event_type: row.event_type,
            channel: row.channel,
            recipient: row.recipient_employee_id ?? row.recipient_customer_user_id ?? '',
          }),
        )
        .sort(),
    ).toEqual(
      live
        .map((sent) =>
          keyOf({
            event_type: sent.eventType,
            channel: sent.channel,
            recipient: sent.recipient.id,
          }),
        )
        .sort(),
    );
    // Only the sunk world wrote to the sink.
    expect(await sinkRows()).toHaveLength(sunk.length);
  });

  it('sends nothing twice, however often the job runs', async () => {
    await queueEveryChannel();
    const adapters = { in_app: inAppAdapter };
    await dispatch(adapters, 'sink');
    await dispatch(adapters, 'sink', minutesAfter(NOW, 5));
    await dispatch(adapters, 'sink', minutesAfter(NOW, 60));

    expect(await sinkRows()).toHaveLength(8);
  });

  it('proves the spy is wired: the same push, live, does reach Expo', async () => {
    await queueEveryChannel();
    const spy = spiedFetch();

    await dispatch({ in_app: inAppAdapter, push: expoPushAdapter({ fetch: spy.fetch }) }, 'live');

    // Two people, one handset each: two requests. Without this case a spy
    // that was never connected would pass every assertion above.
    expect(spy.calls).toBe(2);
    expect(await sinkRows()).toHaveLength(0);
  });
});

describe('a test call (test_mode at creation)', () => {
  it('may be opened by the office and management, and by nobody else', async () => {
    for (const person of [office, owner]) {
      const call = await openCall(person.authUserId, true, 'תרגיל');
      expect(call.test_mode).toBe(true);
    }

    // The customer on their own site: refused, not quietly opened as a real call.
    const customer = await api.post(
      '/sos',
      { site_id: siteId, description: 'תרגיל', test_mode: true },
      { as: accountOwner.authUserId, now: NOW },
    );
    expect(customer.status).toBe(403);
    expect(errorCode(customer)).toBe('ROLE_NOT_PERMITTED');

    // Technicians cannot open a call at all (they claim); a test call is no exception.
    for (const person of [technician, senior]) {
      const refused = await api.post(
        '/sos',
        { site_id: siteId, description: 'תרגיל', test_mode: true },
        { as: person.authUserId, now: NOW },
      );
      expect(refused.status).toBe(403);
    }

    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.sos_requests`,
    );
    expect(rows[0]!.count).toBe('2');
  });

  it('is shown as a test call to everyone who reads it, the customer included', async () => {
    const test = await openCall(office.authUserId, true, 'תרגיל');
    const real = await openCall(office.authUserId, false, 'אמיתי');

    const customerList = expectData<{ items: { id: string; test_mode: boolean }[] }>(
      await api.get('/sos', { as: accountOwner.authUserId }),
    );
    const byId = new Map(customerList.items.map((item) => [item.id, item.test_mode]));
    expect(byId.get(test.id)).toBe(true);
    expect(byId.get(real.id)).toBe(false);

    const staffRead = expectData<{ test_mode: boolean }>(
      await api.get(`/sos/${test.id}`, { as: technician.authUserId }),
    );
    expect(staffRead.test_mode).toBe(true);
  });

  it('is audited and journalled as a test', async () => {
    const test = await openCall(office.authUserId, true, 'תרגיל');

    const audit = await pool.query<{ new_value: { test_mode?: boolean } }>(
      `select new_value from public.audit_log where entity_id = $1 and action = 'sos.created'`,
      [test.id],
    );
    expect(audit.rows[0]!.new_value.test_mode).toBe(true);

    const journal = await pool.query<{ detail: string }>(
      `select detail from public.sos_escalation_log
        where sos_request_id = $1 and event_type = 'created'`,
      [test.id],
    );
    expect(journal.rows[0]!.detail).toMatch(/^קריאת בדיקה/);
  });

  it('keeps the flag fixed, on the call and on every delivery of it', async () => {
    const test = await openCall(office.authUserId, true, 'תרגיל');

    await expect(
      pool.query(`update public.sos_requests set test_mode = false where id = $1`, [test.id]),
    ).rejects.toThrow(/test_mode is fixed/);
    await expect(
      pool.query(
        `update public.notification_deliveries d set test_mode = false
           from public.business_events e
          where e.id = d.business_event_id and e.related_entity_id = $1`,
        [test.id],
      ),
    ).rejects.toThrow(/test_mode is fixed/);
  });

  it('sends its broadcast and its reminders to the sink while an ordinary call beside it goes out live', async () => {
    const test = await openCall(office.authUserId, true, 'תרגיל: הפסקת קירור');
    const real = await openCall(office.authUserId, false, 'הפסקת קירור');

    // Minute 5 and minute 10, on the fake clock.
    const database = pgDatabase(pool);
    const five = await sweepSosReminders(database, { now: minutesAfter(NOW, 5) });
    const ten = await sweepSosReminders(database, { now: minutesAfter(NOW, 10) });
    // Both calls are reminded about: a test call is not suppressed like a
    // demonstration call, it runs the whole path.
    expect(five).toMatchObject({ reminders_sent: 2 });
    expect(ten).toMatchObject({ reminders_sent: 2 });

    // The environment is live: the real Expo adapter, and fakes elsewhere.
    const spy = spiedFetch();
    const inApp = recordingAdapter({ delivered: true });
    const whatsapp = recordingAdapter();
    await dispatch(
      { in_app: inApp, push: expoPushAdapter({ fetch: spy.fetch }), whatsapp },
      'live',
      minutesAfter(NOW, 10),
    );

    const testDeliveries = await deliveriesOfCall(test.id);
    const realDeliveries = await deliveriesOfCall(real.id);
    const testIds = new Set(testDeliveries.map((row) => row.id));

    // Broadcast (3 people x in-app, push, WhatsApp) + minute 5 (2 people x
    // in-app, push) + minute 10 (3 people x in-app, push) = 19, on each call.
    expect(testDeliveries).toHaveLength(19);
    expect(realDeliveries).toHaveLength(19);

    // Not one message of the test call reached a provider or an adapter —
    // in-app included — while the ordinary call's did.
    expect(spy.messages.filter((message) => testIds.has(message.data.delivery_id))).toEqual([]);
    expect(inApp.sent.filter((sent) => testIds.has(sent.deliveryId))).toEqual([]);
    expect(whatsapp.sent.filter((sent) => testIds.has(sent.deliveryId))).toEqual([]);
    expect(spy.messages).toHaveLength(
      realDeliveries.filter((row) => row.channel === 'push').length,
    );

    // Every test delivery is marked, labelled, and went to the sink.
    for (const row of testDeliveries) {
      expect(row.test_mode).toBe(true);
      expect(row.title).toMatch(/^קריאת בדיקה: /);
      expect(row.status).toBe('sent');
      expect(row.provider_message_id).toMatch(/^sink:/);
    }
    for (const row of realDeliveries) expect(row.test_mode).toBe(false);

    // The sink holds exactly what the ordinary call sent live: the same
    // events, to the same people, on the same channels, as many times.
    const sunk = await sinkRows('related_entity_id = $1', [test.id]);
    expect(sunk.every((row) => row.reason === 'test_call')).toBe(true);
    const liveSent = [...inApp.sent, ...whatsapp.sent].map((sent) =>
      keyOf({ event_type: sent.eventType, channel: sent.channel, recipient: sent.recipient.id }),
    );
    const pushSent = spy.messages.map((message) => {
      const row = realDeliveries.find((delivery) => delivery.id === message.data.delivery_id)!;
      return keyOf({
        event_type: row.event_type,
        channel: 'push',
        recipient: row.recipient_employee_id,
      });
    });
    expect(
      sunk
        .map((row) =>
          keyOf({
            event_type: row.event_type,
            channel: row.channel,
            recipient: row.recipient_employee_id ?? '',
          }),
        )
        .sort(),
    ).toEqual([...liveSent, ...pushSent].sort());
    // The people: the routed technician, the senior, management — and not the
    // technician who has nothing to do with the site.
    expect(new Set(sunk.map((row) => row.recipient_employee_id))).toEqual(
      new Set([technician.employeeId, senior.employeeId, owner.employeeId]),
    );
    expect(sunk.some((row) => row.recipient_employee_id === bystander.employeeId)).toBe(false);
  });

  it('never appears in anybody’s inbox, through the API or straight from the table', async () => {
    const test = await openCall(office.authUserId, true, 'תרגיל');
    const real = await openCall(office.authUserId, false, 'אמיתי');

    for (const person of [technician, senior, owner]) {
      const inbox = expectData<{
        items: { related_entity_id: string }[];
        unread_count: number;
      }>(await api.get('/notifications', { as: person.authUserId }));
      const about = inbox.items.map((item) => item.related_entity_id);
      expect(about).toContain(real.id);
      expect(about).not.toContain(test.id);
      expect(inbox.unread_count).toBe(1);

      // The data layer says the same, for a client reading the table itself:
      // their own deliveries, and not one of the test call's (whose rows do
      // exist, three per person).
      const flags = await asAuthUser(pool, person.authUserId, async (client) => {
        const { rows } = await client.query<{ test_mode: boolean }>(
          `select test_mode from public.notification_deliveries`,
        );
        return rows.map((row) => row.test_mode);
      });
      expect(flags).toHaveLength(3);
      expect(flags.every((flag) => !flag)).toBe(true);
    }
    const { rows: stored } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.notification_deliveries where test_mode`,
    );
    expect(stored[0]!.count).toBe('9');

    // Marking everything read touches only the real ones.
    const marked = expectData<{ marked: number }>(
      await api.post('/notifications/read', { all_unread: true }, { as: owner.authUserId }),
    );
    expect(marked.marked).toBe(1);
  });

  it('marks the deliveries of every path that talks about the call', async () => {
    const test = await openCall(office.authUserId, true, 'תרגיל');

    // Routed by hand, then taken and escalated: each of these queues its own
    // notifications, written by a different line of code.
    expectData(
      await api.post(
        `/sos/${test.id}/assign`,
        { assigned_employee_id: bystander.employeeId },
        { as: office.authUserId, now: NOW },
      ),
    );
    expectData(await api.post(`/sos/${test.id}/claim`, {}, { as: bystander.authUserId, now: NOW }));
    expectData(
      await api.post(
        `/sos/${test.id}/escalate`,
        { reason: 'צריך בכיר' },
        { as: bystander.authUserId, now: NOW },
      ),
    );

    const deliveries = await deliveriesOfCall(test.id);
    expect(new Set(deliveries.map((row) => row.event_type))).toEqual(
      new Set(['sos_created', 'sos_escalated']),
    );
    expect(deliveries.every((row) => row.test_mode)).toBe(true);

    // Nothing is waiting for a channel nobody configured: the sink takes it all.
    const summary = await dispatch({}, 'live');
    expect(summary.unconfigured).toEqual({});
    expect(summary.sunk).toBe(deliveries.length);
  });
});

describe('reading the sink', () => {
  it('is the owner’s alone', async () => {
    const test = await openCall(office.authUserId, true, 'תרגיל');
    await dispatch({}, 'live');

    const read = expectData<{
      items: { related_entity_id: string; reason: string; recipient_name: string | null }[];
    }>(await api.get(`/notification-sink?related_entity_id=${test.id}`, { as: owner.authUserId }));
    expect(read.items).toHaveLength(9);
    expect(read.items.every((item) => item.reason === 'test_call')).toBe(true);
    expect(read.items.map((item) => item.recipient_name)).toContain('בכיר');

    for (const person of [office, senior, technician]) {
      const refused = await api.get('/notification-sink', { as: person.authUserId });
      expect(refused.status).toBe(403);
    }
    const customer = await api.get('/notification-sink', { as: accountOwner.authUserId });
    expect(customer.status).toBe(403);
    const anonymous = await api.get('/notification-sink', { as: null });
    expect(anonymous.status).toBe(401);
  });

  it('cannot be read from the table by any client, management included', async () => {
    await openCall(office.authUserId, true, 'תרגיל');
    await dispatch({}, 'live');
    expect((await sinkRows()).length).toBeGreaterThan(0);

    for (const person of [owner, office, senior, technician]) {
      expect(await canReadAny(pool, person.authUserId, 'notification_sink')).toBe(false);
    }
    expect(await canReadAny(pool, accountOwner.authUserId, 'notification_sink')).toBe(false);
    expect(await canReadAny(pool, null, 'notification_sink')).toBe(false);
  });

  it('is never edited or deleted', async () => {
    await openCall(office.authUserId, true, 'תרגיל');
    await dispatch({}, 'live');

    await expect(pool.query(`update public.notification_sink set title = 'x'`)).rejects.toThrow();
    await expect(pool.query(`delete from public.notification_sink`)).rejects.toThrow();
  });
});
