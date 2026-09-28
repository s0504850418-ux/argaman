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
  NotificationChannelAdapter,
  NotificationDeliveryMode,
  OutboundNotification,
} from '@argaman/server-core';
import { TICKET_ATTACHMENTS_BUCKET } from '@argaman/shared-types';

import { createTestApi, expectData, pgDatabase } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import { createEmployee, truncateAll } from '../helpers/factories.ts';

/**
 * Release gates item 10: the whole business cycle, end to end, with every
 * notification kept away from real people.
 *
 * Through the real router, the real handlers and a real (embedded) database —
 * nothing below writes a business row by hand except the staff themselves,
 * who exist before the cycle starts:
 *
 *   1. management creates the customer, the site and the plan; the plan's
 *      pattern schedules the visits; the customer's portal user is invited;
 *   2. the customer opens a ticket from the portal, the office assigns a
 *      technician, the technician starts, photographs, completes and closes
 *      the visit, and the customer reads the completion in the portal;
 *   3. the customer opens an SOS; the five-minute sweep reminds at minute 5
 *      and minute 10 on a fake clock; the technician claims, travels, arrives
 *      and signs departure (DECISIONS.md section 39); the billing run prices
 *      it at the one rate (section 32); the customer sees the charge and the
 *      balance; management records the payment by hand, and the balance
 *      falls by exactly that amount;
 *   4. the same SOS as a test call ("קריאת בדיקה"), opened by the office on
 *      the customer's behalf, in an environment that is otherwise live.
 *
 * Every dispatch in 1-3 runs in NOTIFICATION_DELIVERY_MODE=sink, with the
 * real Expo adapter wired to a spy and recording fakes on WhatsApp, SMS and
 * e-mail: the spy and the fakes must end the cycle untouched, every external
 * delivery must be in the sink, and every in-app delivery in its recipient's
 * inbox (in-app is not a provider: the row is the inbox). In 4 the
 * environment is live and the test call alone keeps everything — in-app
 * included — out of every adapter.
 *
 * Payments: this system has no payment gateway. A payment is recorded by
 * `owner_admin` against a charge (POST /charges/:id/payment) after it arrived
 * by transfer, cheque or cash, so there is nothing to route to a sink; the
 * cycle records one by hand, as the business does.
 */

interface Staff {
  employeeId: string;
  authUserId: string;
}

interface SpiedFetch {
  fetch: typeof fetch;
  calls: number;
}

function spiedFetch(): SpiedFetch {
  const spy: SpiedFetch = {
    calls: 0,
    fetch: (_input, init) => {
      spy.calls += 1;
      const body = typeof init?.body === 'string' ? init.body : '[]';
      const sent = JSON.parse(body) as unknown[];
      return Promise.resolve(
        new Response(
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

/** Everything that could carry a message out of the system, watched. */
function providers() {
  return {
    push: spiedFetch(),
    whatsapp: recordingAdapter(),
    sms: recordingAdapter(),
    email: recordingAdapter(),
    // Only used where the environment is live, to prove a test call's in-app
    // deliveries never reached even the inbox adapter.
    inApp: recordingAdapter({ delivered: true }),
  };
}
type Providers = ReturnType<typeof providers>;

/** Money in agorot, so balances are compared exactly (parseFloat is banned). */
function agorot(value: string): bigint {
  const [whole, fraction = ''] = value.split('.');
  const sign = whole!.startsWith('-') ? -1n : 1n;
  return sign * (BigInt(whole!.replace('-', '')) * 100n + BigInt(fraction.padEnd(2, '0')));
}

let pool: Pool;
let api: TestApi;
let owner: Staff;
let office: Staff;
let senior: Staff;
let technician: Staff;

// Sunday 6 September 2026, 10:00 in Jerusalem (UTC+3).
const SETUP_AT = new Date('2026-09-06T07:00:00.000Z');
// Tuesday 8 September, 09:30: the first scheduled visit.
const VISIT_AT = new Date('2026-09-08T06:30:00.000Z');
// Thursday 10 September, 09:00: inside the default service window.
const SOS_AT = new Date('2026-09-10T06:00:00.000Z');
// Friday 11 September: the billing run.
const BILLING_AT = new Date('2026-09-11T08:00:00.000Z');
const minutes = (base: Date, count: number) => new Date(base.getTime() + count * 60_000);

function dispatch(mode: NotificationDeliveryMode, at: Date, watched: Providers) {
  return dispatchNotifications(pgDatabase(pool), {
    mode,
    now: at,
    batchSize: 500,
    adapters: {
      in_app: mode === 'live' ? watched.inApp : inAppAdapter,
      push: expoPushAdapter({ fetch: watched.push.fetch }),
      whatsapp: watched.whatsapp,
      sms: watched.sms,
      email: watched.email,
    },
  });
}

interface Business {
  customerId: string;
  siteId: string;
  visitId: string;
  portal: { customerUserId: string; authUserId: string };
}

/** Step 1: management sets the customer up, and the plan schedules the visits. */
async function openBusiness(watched: Providers, mode: NotificationDeliveryMode): Promise<Business> {
  const site = expectData<{ id: string; customer_id: string; created_customer: boolean }>(
    await api.post(
      '/sites',
      {
        customer_name: 'מאפיית הגליל',
        legal_name: 'מאפיית הגליל בע"מ',
        name: 'סניף כרמיאל',
        address: 'השוק 4, כרמיאל',
        service_area: 'Galilee',
      },
      { as: owner.authUserId, now: SETUP_AT },
    ),
  );
  expect(site.created_customer).toBe(true);

  const plan = expectData<{ plan: { id: string }; visits_created: number }>(
    await api.post(
      `/sites/${site.id}/plan/change`,
      {
        visits_per_month: 4,
        hours_per_visit: '2.00',
        monthly_price: '1200.00',
        sos_hourly_rate: '250.00',
        valid_from: '2026-09-06',
        change_reason: 'לקוח חדש',
        pattern: {
          frequency: 'weekly',
          day_of_week: 2,
          start_time_local: '09:00',
          duration_minutes: 120,
          anchor_date: '2026-09-08',
        },
      },
      { as: owner.authUserId, now: SETUP_AT },
    ),
  );
  expect(plan.visits_created).toBeGreaterThan(0);

  const visits = expectData<{ items: { id: string; scheduled_date: string; status: string }[] }>(
    await api.get(`/visits?site_id=${site.id}&from=2026-09-08&to=2026-09-08`, {
      as: owner.authUserId,
      now: SETUP_AT,
    }),
  );
  expect(visits.items.map((visit) => visit.status)).toEqual(['scheduled']);
  const visitId = visits.items[0]!.id;

  const invited = expectData<{ customer_user_id: string; invited: boolean }>(
    await api.post(
      '/customer-users/invite',
      {
        customer_id: site.customer_id,
        email: 'owner@galil-bakery.test',
        full_name: 'רונית מהמאפייה',
        role: 'primary_account_owner',
      },
      { as: owner.authUserId, now: SETUP_AT },
    ),
  );
  expect(invited.invited).toBe(true);
  const { rows } = await pool.query<{ auth_user_id: string }>(
    `select auth_user_id from public.customer_users where id = $1`,
    [invited.customer_user_id],
  );

  // The office routes the technician onto the first visit; from here on they
  // are also the site's regular technician, whom an SOS is routed to.
  expectData(
    await api.post(
      `/visits/${visitId}/assign`,
      { assignments: [{ employee_id: technician.employeeId, role_on_visit: 'primary' }] },
      { as: office.authUserId, now: SETUP_AT },
    ),
  );

  await dispatch(mode, SETUP_AT, watched);

  return {
    customerId: site.customer_id,
    siteId: site.id,
    visitId,
    portal: { customerUserId: invited.customer_user_id, authUserId: rows[0]!.auth_user_id },
  };
}

interface DeliveryRow {
  id: string;
  event_type: string;
  related_entity_id: string;
  channel: string;
  status: string;
  provider_message_id: string | null;
  test_mode: boolean;
  recipient: string;
}

async function allDeliveries(): Promise<DeliveryRow[]> {
  const { rows } = await pool.query<DeliveryRow>(
    `select d.id, e.event_type, e.related_entity_id, d.channel::text as channel,
            d.status::text as status, d.provider_message_id, d.test_mode,
            coalesce(d.recipient_employee_id, d.recipient_customer_user_id) as recipient
       from public.notification_deliveries d
       join public.business_events e on e.id = d.business_event_id
      order by d.created_at, d.id`,
  );
  return rows;
}

async function sinkByDelivery(): Promise<Map<string, { id: string; reason: string }>> {
  const { rows } = await pool.query<{
    id: string;
    notification_delivery_id: string;
    reason: string;
  }>(`select id, notification_delivery_id, reason from public.notification_sink`);
  return new Map(rows.map((row) => [row.notification_delivery_id, row]));
}

/**
 * The environment-wide promise: nothing reached a provider, every external
 * delivery is in the sink, every in-app delivery is in its inbox, and
 * nothing is left waiting.
 */
async function expectNothingLeftTheSystem(watched: Providers): Promise<DeliveryRow[]> {
  expect(watched.push.calls, 'Expo was called').toBe(0);
  expect(watched.whatsapp.sent).toEqual([]);
  expect(watched.sms.sent).toEqual([]);
  expect(watched.email.sent).toEqual([]);

  const deliveries = await allDeliveries();
  const sink = await sinkByDelivery();
  expect(deliveries.length).toBeGreaterThan(0);

  for (const delivery of deliveries) {
    const sunk = sink.get(delivery.id);
    if (delivery.channel === 'in_app' && !delivery.test_mode) {
      expect(delivery.status, delivery.event_type).toBe('delivered');
      expect(sunk, delivery.event_type).toBeUndefined();
    } else {
      expect(delivery.status, `${delivery.event_type} ${delivery.channel}`).toBe('sent');
      expect(sunk, `${delivery.event_type} ${delivery.channel}`).toBeDefined();
      expect(delivery.provider_message_id).toBe(`sink:${sunk!.id}`);
    }
  }
  // Exactly the external deliveries (and a test call's), one row each.
  expect(sink.size).toBe(
    deliveries.filter((row) => row.channel !== 'in_app' || row.test_mode).length,
  );
  return deliveries;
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
  owner = await createEmployee(pool, 'owner_admin', { fullName: 'אבי — הנהלה' });
  office = await createEmployee(pool, 'office_staff', { fullName: 'מיכל — משרד' });
  senior = await createEmployee(pool, 'senior_technician', { fullName: 'יוסי — בכיר' });
  technician = await createEmployee(pool, 'technician', { fullName: 'דני — טכנאי' });

  // Every member of staff has a handset: a push that escaped would really leave.
  for (const person of [owner, office, senior, technician]) {
    await pool.query(
      `insert into public.device_tokens (owner_type, owner_employee_id, platform, token)
       values ('employee', $1, 'android', $2)`,
      [person.employeeId, `ExponentPushToken[${randomUUID()}]`],
    );
  }
});

describe('the business cycle, notifications to the sink', () => {
  it('carries a ticket from the customer to a completed visit the customer can read', async () => {
    const watched = providers();
    const business = await openBusiness(watched, 'sink');
    const customer = business.portal.authUserId;

    // The customer opens a ticket from the portal. It lands on the next visit.
    const ticket = expectData<{ id: string; status: string; visit_id: string }>(
      await api.post(
        '/tickets',
        {
          site_id: business.siteId,
          title: 'התנור השני לא מגיע לטמפרטורה',
          description: 'מאז יום שישי',
          priority: 'high',
        },
        { as: customer, now: minutes(SETUP_AT, 60) },
      ),
    );
    expect(ticket.status).toBe('assigned_to_visit');
    expect(ticket.visit_id).toBe(business.visitId);
    await dispatch('sink', minutes(SETUP_AT, 61), watched);

    // The technician sees it on the day, starts the visit and the ticket.
    const day = expectData<{ visits: { id: string; tickets: { id: string }[] }[] }>(
      await api.get(`/technicians/${technician.employeeId}/day?date=2026-09-08`, {
        as: technician.authUserId,
        now: VISIT_AT,
      }),
    );
    expect(day.visits.map((visit) => visit.id)).toEqual([business.visitId]);
    expect(day.visits[0]!.tickets.map((item) => item.id)).toEqual([ticket.id]);

    expectData(
      await api.patch(
        `/visits/${business.visitId}/status`,
        { status: 'in_progress' },
        { as: technician.authUserId, now: VISIT_AT },
      ),
    );
    expectData(
      await api.patch(
        `/tickets/${ticket.id}/status`,
        { status: 'in_progress' },
        { as: technician.authUserId, now: VISIT_AT },
      ),
    );

    // The completion photo, then the ticket closes, then the visit.
    const photo = expectData<{ id: string; upload_path: string }>(
      await api.post(
        `/tickets/${ticket.id}/attachments`,
        {
          file_name: 'after.jpg',
          declared_mime_type: 'image/jpeg',
          file_size_bytes: 180_000,
          tag: 'after',
        },
        { as: technician.authUserId, now: minutes(VISIT_AT, 80) },
      ),
    );
    // Stands in for the client's PUT to the signed upload URL — confirm reads
    // the object back and checks its declared MIME type against real bytes.
    api.storage.objects.set(
      `${TICKET_ATTACHMENTS_BUCKET}/${photo.upload_path}`,
      new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]),
    );
    expectData(
      await api.post(
        `/tickets/${ticket.id}/attachments/${photo.id}/confirm`,
        {},
        { as: technician.authUserId, now: minutes(VISIT_AT, 81) },
      ),
    );
    expect(
      expectData<{ status: string }>(
        await api.patch(
          `/tickets/${ticket.id}/status`,
          { status: 'done' },
          { as: technician.authUserId, now: minutes(VISIT_AT, 85) },
        ),
      ).status,
    ).toBe('done');
    expect(
      expectData<{ status: string }>(
        await api.patch(
          `/visits/${business.visitId}/status`,
          { status: 'completed' },
          { as: technician.authUserId, now: minutes(VISIT_AT, 90) },
        ),
      ).status,
    ).toBe('completed');
    await dispatch('sink', minutes(VISIT_AT, 91), watched);

    // The customer reads the completion in the portal: the ticket, the visit,
    // and the notification in their inbox.
    expect(
      expectData<{ status: string }>(
        await api.get(`/tickets/${ticket.id}`, { as: customer, now: minutes(VISIT_AT, 120) }),
      ).status,
    ).toBe('done');
    expect(
      expectData<{ status: string }>(
        await api.get(`/visits/${business.visitId}`, { as: customer, now: minutes(VISIT_AT, 120) }),
      ).status,
    ).toBe('completed');
    const inbox = expectData<{ items: { title: string; related_entity_id: string }[] }>(
      await api.get('/notifications', { as: customer }),
    );
    expect(inbox.items).toContainEqual(
      expect.objectContaining({ title: 'הקריאה הושלמה', related_entity_id: ticket.id }),
    );

    // Nothing left the system. The ticket cycle notifies in-app only (the
    // routes queue no external channel), so its deliveries are all in inboxes.
    const deliveries = await expectNothingLeftTheSystem(watched);
    expect(new Set(deliveries.map((row) => row.event_type))).toEqual(
      new Set(['visit_scheduled', 'ticket_created', 'ticket_completed']),
    );
  });

  it('carries a customer’s SOS from the first alarm to a paid charge', async () => {
    const watched = providers();
    const business = await openBusiness(watched, 'sink');
    const customer = business.portal.authUserId;

    // The customer opens the call from the portal.
    const call = expectData<{ id: string; assigned_employee_id: string; test_mode: boolean }>(
      await api.post(
        '/sos',
        { site_id: business.siteId, description: 'המקרר הראשי כבה, סחורה בסכנה' },
        { as: customer, now: SOS_AT },
      ),
    );
    expect(call.assigned_employee_id).toBe(technician.employeeId);
    expect(call.test_mode).toBe(false);
    await dispatch('sink', SOS_AT, watched);

    // Nobody has taken it: minute 5, then minute 10, on the fake clock.
    const database = pgDatabase(pool);
    expect(await sweepSosReminders(database, { now: minutes(SOS_AT, 5) })).toMatchObject({
      reminders_sent: 1,
      recipients: 2,
    });
    await dispatch('sink', minutes(SOS_AT, 5), watched);
    expect(await sweepSosReminders(database, { now: minutes(SOS_AT, 10) })).toMatchObject({
      reminders_sent: 1,
      recipients: 3,
    });
    await dispatch('sink', minutes(SOS_AT, 10), watched);

    // The technician takes it, travels, arrives, and signs departure after an
    // hour and a half on site; then closes it.
    const as = (at: Date) => ({ as: technician.authUserId, now: at });
    expectData(await api.post(`/sos/${call.id}/claim`, {}, as(minutes(SOS_AT, 12))));
    expectData(
      await api.patch(`/sos/${call.id}/status`, { status: 'en_route' }, as(minutes(SOS_AT, 14))),
    );
    expectData(await api.post(`/sos/${call.id}/arrived`, {}, as(minutes(SOS_AT, 60))));
    expectData(await api.post(`/sos/${call.id}/departed`, {}, as(minutes(SOS_AT, 150))));
    expect(
      expectData<{ status: string; billing_status: string }>(
        await api.patch(
          `/sos/${call.id}/status`,
          { status: 'resolved', note: 'הוחלף מדחס' },
          as(minutes(SOS_AT, 155)),
        ),
      ),
    ).toMatchObject({ status: 'resolved', billing_status: 'billable' });

    // A claimed call is reminded about no more.
    expect(await sweepSosReminders(database, { now: minutes(SOS_AT, 20) })).toMatchObject({
      reminders_sent: 0,
    });
    await dispatch('sink', minutes(SOS_AT, 160), watched);

    // The billing run prices it at the one rate: 250 for the first hour and
    // 250 x 0.5 for the half hour after it = 375.00, VAT 18% = 67.50.
    expectData(
      await api.post(
        '/billing/run',
        { period_start: '2026-09-01' },
        { as: owner.authUserId, now: BILLING_AT },
      ),
    );

    const before = expectData<{
      items: {
        id: string;
        charge_type: string;
        amount: string;
        vat_amount: string;
        total: string;
        status: string;
      }[];
      outstanding_balance: string;
    }>(await api.get(`/sites/${business.siteId}/charges`, { as: customer, now: BILLING_AT }));
    const sosCharge = before.items.find((charge) => charge.charge_type === 'sos');
    expect(sosCharge).toMatchObject({
      amount: '375.00',
      vat_amount: '67.50',
      total: '442.50',
      status: 'unpaid',
    });
    // The balance is every unpaid charge of the site, the SOS among them.
    expect(agorot(before.outstanding_balance)).toBe(
      before.items
        .filter((charge) => charge.status === 'unpaid')
        .reduce((sum, charge) => sum + agorot(charge.total), 0n),
    );
    expect(
      expectData<{ billing_status: string }>(
        await api.get(`/sos/${call.id}`, { as: customer, now: BILLING_AT }),
      ).billing_status,
    ).toBe('charged');

    // The money arrives by bank transfer; management records it by hand.
    expectData(
      await api.post(
        `/charges/${sosCharge!.id}/payment`,
        { amount: '442.50', method: 'העברה בנקאית', note: 'אסמכתא 55210' },
        { as: owner.authUserId, now: minutes(BILLING_AT, 60) },
      ),
    );
    const after = expectData<{
      items: { id: string; status: string }[];
      outstanding_balance: string;
    }>(await api.get(`/sites/${business.siteId}/charges`, { as: customer }));
    expect(after.items.find((charge) => charge.id === sosCharge!.id)?.status).toBe('paid');
    expect(agorot(before.outstanding_balance) - agorot(after.outstanding_balance)).toBe(44250n);

    // Nothing left the system; the call's external messages are all in the
    // sink: WhatsApp and push of the broadcast to the technician, the senior
    // and management (6), push of minute 5 to two people (2) and of minute 10
    // to three (3).
    const deliveries = await expectNothingLeftTheSystem(watched);
    const ofCall = deliveries.filter((row) => row.related_entity_id === call.id);
    expect(ofCall.filter((row) => row.channel !== 'in_app')).toHaveLength(11);
    expect(ofCall.filter((row) => row.channel === 'in_app')).toHaveLength(8);
    expect(new Set(ofCall.map((row) => row.recipient))).toEqual(
      new Set([technician.employeeId, senior.employeeId, owner.employeeId]),
    );
  });

  it('runs the same SOS as a test call in a live environment, and not one message leaves', async () => {
    const watched = providers();
    const business = await openBusiness(watched, 'live');
    // The setup is live and ordinary: its in-app deliveries went to the inbox.
    const setupInApp = watched.inApp.sent.length;
    expect(setupInApp).toBeGreaterThan(0);

    // The customer cannot open a test call; the office opens it for them.
    const refused = await api.post(
      '/sos',
      { site_id: business.siteId, description: 'תרגיל', test_mode: true },
      { as: business.portal.authUserId, now: SOS_AT },
    );
    expect(refused.status).toBe(403);

    const call = expectData<{ id: string; test_mode: boolean }>(
      await api.post(
        '/sos',
        { site_id: business.siteId, description: 'תרגיל: המקרר הראשי כבה', test_mode: true },
        { as: office.authUserId, now: SOS_AT },
      ),
    );
    expect(call.test_mode).toBe(true);
    await dispatch('live', SOS_AT, watched);

    const database = pgDatabase(pool);
    await sweepSosReminders(database, { now: minutes(SOS_AT, 5) });
    await dispatch('live', minutes(SOS_AT, 5), watched);
    await sweepSosReminders(database, { now: minutes(SOS_AT, 10) });
    await dispatch('live', minutes(SOS_AT, 10), watched);

    const as = (at: Date) => ({ as: technician.authUserId, now: at });
    expectData(await api.post(`/sos/${call.id}/claim`, {}, as(minutes(SOS_AT, 12))));
    expectData(
      await api.patch(`/sos/${call.id}/status`, { status: 'en_route' }, as(minutes(SOS_AT, 14))),
    );
    expectData(await api.post(`/sos/${call.id}/arrived`, {}, as(minutes(SOS_AT, 60))));
    expectData(await api.post(`/sos/${call.id}/departed`, {}, as(minutes(SOS_AT, 150))));
    expectData(
      await api.patch(
        `/sos/${call.id}/status`,
        { status: 'resolved', note: 'תרגיל הסתיים' },
        as(minutes(SOS_AT, 155)),
      ),
    );
    await dispatch('live', minutes(SOS_AT, 160), watched);

    // Not one message of the call reached any adapter — the live in-app one
    // included — and nothing new reached a provider at all.
    expect(watched.push.calls).toBe(0);
    expect(watched.whatsapp.sent).toEqual([]);
    expect(watched.inApp.sent).toHaveLength(setupInApp);

    const deliveries = (await allDeliveries()).filter((row) => row.related_entity_id === call.id);
    const sink = await sinkByDelivery();
    expect(deliveries).toHaveLength(19);
    for (const delivery of deliveries) {
      expect(delivery.test_mode).toBe(true);
      expect(delivery.status).toBe('sent');
      expect(sink.get(delivery.id)?.reason).toBe('test_call');
    }
    expect(sink.size).toBe(19);

    // The owner reads the drill back in the sink, by name.
    const read = expectData<{ items: { recipient_name: string | null }[] }>(
      await api.get(`/notification-sink?related_entity_id=${call.id}`, { as: owner.authUserId }),
    );
    expect(new Set(read.items.map((item) => item.recipient_name))).toEqual(
      new Set(['דני — טכנאי', 'יוסי — בכיר', 'אבי — הנהלה']),
    );

    /*
     * A test call never bills (owner decision, night round 2026-09-28):
     * `issueSosCharge` — the one pricing path the billing run and
     * management's decision both call — refuses before pricing anything, so
     * a drill worked to departure at a real customer's site earns that
     * customer no charge at all.
     */
    expectData(
      await api.post(
        '/billing/run',
        { period_start: '2026-09-01' },
        { as: owner.authUserId, now: BILLING_AT },
      ),
    );
    const charges = expectData<{ items: { charge_type: string; total: string }[] }>(
      await api.get(`/sites/${business.siteId}/charges`, { as: business.portal.authUserId }),
    );
    expect(charges.items.find((charge) => charge.charge_type === 'sos')).toBeUndefined();
  });
});
