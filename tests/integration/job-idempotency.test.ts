import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { MAX_DELIVERY_ATTEMPTS, RETRY_BACKOFF_SECONDS } from '@argaman/business-rules';
import {
  JOB_NAMES,
  allRoutes,
  dispatchNotifications,
  expoPushAdapter,
  rollVisitWindow,
  runMaintenance,
  sweepSosReminders,
  withJobRun,
} from '@argaman/server-core';
import type {
  Database,
  NotificationAdapters,
  NotificationChannelAdapter,
  OutboundNotification,
} from '@argaman/server-core';

import { createTestApi, errorCode, expectData, pgDatabase } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  createCustomer,
  createCustomerUser,
  createEmployee,
  createSite,
  createSitePlan,
  createSosRequest,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * Every background job, run twice — one after the other and at the same
 * moment — and the delivery worker against a provider that fails.
 *
 * Doc 2 section 11 asks that every scheduled job be safe to run twice, and
 * section 19.13 asks every external channel for a timeout, backoff,
 * deduplication and a way to behave when the provider is down. The per-job
 * files prove each job's own rules; this one proves the property the
 * schedule depends on. pg_cron fires on the minute whether or not the last
 * run finished, the office's "generate now" button runs the same roll as the
 * nightly job, and a deploy's readiness check can land beside either — so
 * "twice at once" is a Tuesday, not an edge case.
 *
 * The push provider is Expo's real adapter (`notifications/expo-push.ts`)
 * with `fetch` replaced by a recorder that answers as Expo would. Nothing
 * here reaches the network.
 */

let pool: Pool;
let database: Database;
let api: TestApi;

const NOW = new Date('2026-09-23T09:00:00.000Z'); // Wednesday, noon in Jerusalem.
const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  database = pgDatabase(pool);
  api = createTestApi(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
});

/**
 * The database, with a pause after every in-transaction read whose text
 * matches `pattern`.
 *
 * A check-then-write race depends on timing: whether two runs both read
 * "missing" before either writes is up to the scheduler, and on a quiet
 * machine they often do not. The pause holds that window open on every run,
 * so a case built on it fails every time the guard is missing rather than
 * some of the time.
 */
function pausingAfter(pattern: RegExp, ms = 150): Database {
  return {
    ...database,
    transaction: (work) =>
      database.transaction((tx) =>
        work({
          query: async <TRow>(text: string, params?: readonly unknown[]) => {
            const rows = await tx.query<TRow>(text, params);
            if (pattern.test(text)) await new Promise((resolve) => setTimeout(resolve, ms));
            return rows;
          },
        }),
      ),
  };
}

async function count(sql: string, params: unknown[] = []): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(sql, params);
  return rows[0]!.n;
}

describe('the SOS reminder sweep, run twice', () => {
  let sosIds: string[];

  beforeEach(async () => {
    await createEmployee(pool, 'owner_admin');
    await createEmployee(pool, 'senior_technician');
    const technician = await createEmployee(pool, 'technician');
    const siteId = await createSite(pool, await createCustomer(pool));
    // Six calls, each waiting eleven minutes: the minute-10 slot, management
    // included. More than one, because a race on one row can be lost by luck;
    // six calls under six sweeps lose it every time without the lock.
    sosIds = [];
    for (let index = 0; index < 6; index += 1) {
      const sosId = await createSosRequest(pool, siteId, technician.employeeId);
      await pool.query(
        `update public.sos_requests
            set requested_at = $2::timestamptz, commitment_starts_at = $2::timestamptz,
                arrival_target_at = $2::timestamptz + interval '3 hours'
          where id = $1`,
        [sosId, at(-11 * 60).toISOString()],
      );
      sosIds.push(sosId);
    }
  });

  /** Reminder rows and deliveries per call, in call order. */
  async function perCall(): Promise<{ reminders: number; deliveries: number }[]> {
    const result: { reminders: number; deliveries: number }[] = [];
    for (const sosId of sosIds) {
      result.push({
        reminders: await count(
          `select count(*)::int as n from public.sos_escalation_log
            where sos_request_id = $1 and event_type = 'reminder_sent'`,
          [sosId],
        ),
        deliveries: await count(
          `select count(*)::int as n from public.notification_deliveries d
             join public.business_events e on e.id = d.business_event_id
            where e.event_type = 'sos_reminder_due' and e.related_entity_id = $1`,
          [sosId],
        ),
      });
    }
    return result;
  }

  // Technician, senior and management, each on in-app and push.
  const ONCE = { reminders: 1, deliveries: 3 * 2 };

  it('one after the other: one reminder per call, one delivery per person and channel', async () => {
    const first = await sweepSosReminders(database, { now: NOW });
    const second = await sweepSosReminders(database, { now: NOW });

    expect(first.reminders_sent).toBe(6);
    expect(second.reminders_sent).toBe(0);
    expect(await perCall()).toEqual(sosIds.map(() => ONCE));
  });

  it('at the same moment: still one reminder per call, however many sweeps race for it', async () => {
    const sweeps = await Promise.all(
      Array.from({ length: 6 }, () => sweepSosReminders(database, { now: NOW })),
    );

    expect(sweeps.reduce((total, sweep) => total + sweep.reminders_sent, 0)).toBe(6);
    expect(await perCall()).toEqual(sosIds.map(() => ONCE));
  });

  it('at the same moment, with the gap between "not sent yet" and the send held open', async () => {
    // Every sweep that got past the "not sent yet" read would send; only the
    // lock on the call, taken before that read, keeps the others out. Without
    // it this case sends every slot once per sweep (18 rows for 6).
    const held = pausingAfter(/from public\.sos_escalation_log\s+where sos_request_id/);

    const sweeps = await Promise.all(
      Array.from({ length: 3 }, () => sweepSosReminders(held, { now: NOW })),
    );

    expect(sweeps.reduce((total, sweep) => total + sweep.reminders_sent, 0)).toBe(6);
    expect(await perCall()).toEqual(sosIds.map(() => ONCE));
  });

  it('holds the slot in the database too: a second row for it is refused', async () => {
    await sweepSosReminders(database, { now: NOW });

    // What a writer that skipped the sweep's lock would do.
    await expect(
      pool.query(
        `insert into public.sos_escalation_log
           (sos_request_id, event_type, previous_state, new_state, detail, occurred_at)
         values ($1, 'reminder_sent', 'open', 'open', 'דקה 10', now())`,
        [sosIds[0]],
      ),
    ).rejects.toThrow(/sos_escalation_log_one_reminder_per_slot/);
  });
});

describe('the visit roll, run twice', () => {
  let siteIds: string[];

  beforeEach(async () => {
    const owner = await createEmployee(pool, 'owner_admin');
    const customerId = await createCustomer(pool);
    siteIds = [];
    for (const name of ['A', 'B', 'C']) {
      const siteId = await createSite(pool, customerId, name);
      const planId = await createSitePlan(pool, siteId, owner.employeeId);
      await pool.query(
        `insert into public.recurring_visit_patterns
           (site_plan_id, frequency, day_of_week, start_time_local, duration_minutes,
            anchor_date, interval_days, active)
         values ($1, 'weekly', 0, '09:00', 180, '2026-09-20', null, true)`,
        [planId],
      );
      siteIds.push(siteId);
    }
  });

  const duplicateDays = () =>
    count(
      `select count(*)::int as n from (
         select site_id, scheduled_date from public.visits
          where deleted_at is null and status <> 'cancelled'
          group by site_id, scheduled_date having count(*) > 1) d`,
    );
  const visits = () =>
    count(
      `select count(*)::int as n from public.visits where deleted_at is null and status <> 'cancelled'`,
    );

  it('one after the other: the second creates nothing', async () => {
    const first = await rollVisitWindow(database, { now: NOW });
    const second = await rollVisitWindow(database, { now: NOW });

    expect(first.visits_created).toBeGreaterThan(0);
    expect(second.visits_created).toBe(0);
    expect(await duplicateDays()).toBe(0);
  });

  it('at the same moment — the nightly job and the office button — never two visits on one day', async () => {
    const alone = await rollVisitWindow(database, { now: NOW });
    const expected = await visits();
    await pool.query(`truncate public.visits cascade`);

    const rolls = await Promise.all([
      rollVisitWindow(database, { now: NOW }),
      rollVisitWindow(database, { now: NOW }),
      rollVisitWindow(database, { now: NOW, siteId: siteIds[0]! }),
    ]);

    expect(await duplicateDays()).toBe(0);
    expect(await visits()).toBe(expected);
    expect(rolls.reduce((total, roll) => total + roll.visits_created, 0)).toBe(
      alone.visits_created,
    );
  });

  it('at the same moment, with the gap between reading the calendar and filling it held open', async () => {
    // Each roll reads a site's existing dates, pauses, then writes what is
    // missing. Only the site's schedule lock, taken before the read, makes
    // the second roll read what the first one wrote.
    const alone = await rollVisitWindow(database, { now: NOW });
    const expected = await visits();
    await pool.query(`truncate public.visits cascade`);
    const held = pausingAfter(/select scheduled_date\s+from public\.visits/);

    const rolls = await Promise.all([
      rollVisitWindow(held, { now: NOW }),
      rollVisitWindow(held, { now: NOW }),
    ]);

    expect(await duplicateDays()).toBe(0);
    expect(await visits()).toBe(expected);
    expect(rolls.reduce((total, roll) => total + roll.visits_created, 0)).toBe(
      alone.visits_created,
    );
  });

  it('a plan change beside the nightly roll: both finish, and no day gets two visits', async () => {
    /*
     * The plan change withdraws a site's future visits and then generates
     * the new ones; the roll generates and withdraws a month's surplus. Both
     * take the site's schedule lock before touching a visit row, so they
     * queue rather than each holding what the other needs — a deadlock
     * would surface here as a 500 on the change.
     */
    const office = await createEmployee(pool, 'office_staff');
    const now = new Date();
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(now);
    const [year, month, day] = today.split('-').map(Number) as [number, number, number];
    const validFrom = new Date(Date.UTC(year, month - 1, day + 45)).toISOString().slice(0, 10);
    await rollVisitWindow(database, { now });

    const [change] = await Promise.all([
      api.post(
        `/sites/${siteIds[0]!}/plan/change`,
        {
          // An upgrade: a downgrade is refused, and the case
          // needs the change to go through and rewrite the schedule.
          visits_per_month: 8,
          hours_per_visit: '3.00',
          monthly_price: '4200.00',
          valid_from: validFrom,
        },
        { as: office.authUserId },
      ),
      rollVisitWindow(database, { now }),
      rollVisitWindow(database, { now, siteId: siteIds[0]! }),
    ]);

    expect(change.status, JSON.stringify(change.body)).toBe(201);
    expect(await duplicateDays()).toBe(0);
  });
});

describe('maintenance and the run record, run twice at once', () => {
  it('prunes each expired key once and records both runs', async () => {
    const employee = await createEmployee(pool, 'office_staff');
    for (let index = 0; index < 5; index += 1) {
      await pool.query(
        `insert into public.idempotency_keys
           (key, actor_type, actor_id, endpoint, request_fingerprint, created_at, expires_at)
         values ($1, 'employee', $2, 'POST /tickets', 'f',
                 $3::timestamptz - interval '2 days', $3::timestamptz - interval '1 hour')`,
        [randomUUID(), employee.employeeId, NOW.toISOString()],
      );
    }

    const runs = await Promise.all([
      withJobRun(database, { jobName: JOB_NAMES.MAINTENANCE, now: NOW }, () =>
        runMaintenance(database, { now: NOW }),
      ),
      withJobRun(database, { jobName: JOB_NAMES.MAINTENANCE, now: NOW }, () =>
        runMaintenance(database, { now: NOW }),
      ),
    ]);

    expect(runs.map((run) => run.status)).toEqual(['succeeded', 'succeeded']);
    expect(
      runs.reduce((total, run) => total + Number(run.result?.idempotency_keys_removed ?? 0), 0),
    ).toBe(5);
    expect(await count(`select count(*)::int as n from public.idempotency_keys`)).toBe(0);
    expect(
      await count(
        `select count(*)::int as n from public.job_runs where job_name = $1 and status = 'succeeded'`,
        [JOB_NAMES.MAINTENANCE],
      ),
    ).toBe(2);
  });
});

/** An adapter that records every send and can be slowed down. */
function recorder(delayMs = 0): NotificationChannelAdapter & { sent: OutboundNotification[] } {
  const sent: OutboundNotification[] = [];
  return {
    sent,
    send: async (notification) => {
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      sent.push(notification);
      return { delivered: notification.channel === 'in_app' };
    },
  };
}

interface RecordedRequest {
  deliveryIds: string[];
  tokens: string[];
}

/**
 * Expo, as far as the adapter can tell: a `fetch` that reads the messages and
 * answers each request from a script. `script(n)` decides the n-th answer.
 */
function fakeExpo(script: (call: number, request: RecordedRequest) => Response): {
  fetch: typeof fetch;
  requests: RecordedRequest[];
} {
  const requests: RecordedRequest[] = [];
  const fetchImpl: typeof fetch = (_input, init) => {
    // The adapter always sends a JSON string body.
    const body = typeof init?.body === 'string' ? init.body : '[]';
    const messages = JSON.parse(body) as {
      to: string;
      data: { delivery_id: string };
    }[];
    const request = {
      deliveryIds: [...new Set(messages.map((message) => message.data.delivery_id))],
      tokens: messages.map((message) => message.to),
    };
    requests.push(request);
    return Promise.resolve(script(requests.length, request));
  };
  return { fetch: fetchImpl, requests };
}

const expoOk = (request: RecordedRequest) =>
  new Response(
    JSON.stringify({
      data: request.tokens.map((_token, index) => ({
        status: 'ok',
        id: `ticket-${randomUUID()}-${String(index)}`,
      })),
    }),
    { status: 200 },
  );
const expoDown = () => new Response('upstream unavailable', { status: 503 });

describe('the delivery worker', () => {
  let eventId: string;
  let people: string[];

  async function queue(channel: 'in_app' | 'push', recipient: string): Promise<string> {
    const { rows } = await pool.query<{ id: string }>(
      `insert into public.notification_deliveries
         (business_event_id, recipient_type, recipient_employee_id, channel, title, body)
       values ($1, 'employee', $2, $3::public.notification_channel, 'טכנאי בדרך', 'הטכנאי יצא לאתר')
       returning id`,
      [eventId, recipient, channel],
    );
    return rows[0]!.id;
  }

  async function registerDevice(employeeId: string, token: string): Promise<void> {
    await pool.query(
      `insert into public.device_tokens (owner_type, owner_employee_id, platform, token)
       values ('employee', $1, 'android', $2)`,
      [employeeId, token],
    );
  }

  async function delivery(id: string) {
    const { rows } = await pool.query<{
      status: string;
      retry_count: number;
      next_retry_at: Date | null;
      failure_reason: string | null;
      provider_message_id: string | null;
    }>(
      `select status::text as status, retry_count, next_retry_at, failure_reason, provider_message_id
         from public.notification_deliveries where id = $1`,
      [id],
    );
    return rows[0]!;
  }

  const dispatch = (adapters: NotificationAdapters, now: Date, batchSize = 50) =>
    dispatchNotifications(database, { adapters, now, batchSize });

  beforeEach(async () => {
    people = [];
    for (let index = 0; index < 3; index += 1) {
      people.push((await createEmployee(pool, 'technician')).employeeId);
    }
    const siteId = await createSite(pool, await createCustomer(pool));
    const { rows } = await pool.query<{ id: string }>(
      `insert into public.business_events
         (event_type, related_entity_type, related_entity_id, site_id, payload)
       values ('technician_en_route', 'visits', gen_random_uuid(), $1, '{}'::jsonb)
       returning id`,
      [siteId],
    );
    eventId = rows[0]!.id;
  });

  it('run twice at once over a full queue, sends every delivery exactly once', async () => {
    const ids: string[] = [];
    for (let index = 0; index < 30; index += 1) {
      ids.push(await queue('in_app', people[index % people.length]!));
    }
    // Slow enough that the two runs overlap for their whole length.
    const first = recorder(5);
    const second = recorder(5);

    await Promise.all([
      dispatch({ in_app: first }, NOW, 20),
      dispatch({ in_app: second }, NOW, 20),
      dispatch({ in_app: first }, NOW, 20),
    ]);
    // Whatever the first wave left, one more run finishes.
    await dispatch({ in_app: second }, NOW, 50);

    const sends = [...first.sent, ...second.sent].map((notification) => notification.deliveryId);
    expect(sends.slice().sort()).toEqual(ids.slice().sort());
    for (const id of ids) expect((await delivery(id)).status).toBe('delivered');
  });

  it('never sends a row whose lease ran out mid-run: the next run owns it', async () => {
    /*
     * A run that is still working when its lease expires. The lease (300 s)
     * is what keeps a second run off the rows the first one claimed; a run
     * that kept sending past it could send a row the next run had already
     * re-claimed and sent. Each send is bounded by the send timeout, so the
     * worker stops starting sends once the remaining lease could not cover
     * one, and gives the rest back.
     *
     * The clock is the worker's own elapsed-time source, advanced here as a
     * provider taking two minutes a message would advance it.
     */
    const ids: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      ids.push(await queue('in_app', people[index % people.length]!));
    }
    let elapsed = 0;
    const slow: NotificationChannelAdapter & { sent: string[] } = {
      sent: [],
      send: (notification) => {
        slow.sent.push(notification.deliveryId);
        elapsed += 120_000;
        return Promise.resolve({ delivered: true });
      },
    };

    const first = await dispatchNotifications(database, {
      adapters: { in_app: slow },
      now: NOW,
      clock: () => elapsed,
    });
    // The next scheduled run, five minutes later: the lease has lapsed.
    const next = recorder();
    await dispatch({ in_app: next }, at(301));

    expect(first.attempted).toBeLessThan(5);
    expect(first.released).toBe(5 - first.attempted);
    const all = [...slow.sent, ...next.sent.map((notification) => notification.deliveryId)];
    expect(all.slice().sort()).toEqual(ids.slice().sort());
  });

  describe('against Expo, answering 5xx', () => {
    it('retries on the backoff schedule, then stops at a visible terminal failure', async () => {
      await registerDevice(people[0]!, 'ExponentPushToken[device-one]');
      const id = await queue('push', people[0]!);
      const expo = fakeExpo(() => expoDown());
      const push = expoPushAdapter({ fetch: expo.fetch });

      let clock = 0; // seconds after NOW
      const attemptsAt: number[] = [];
      for (let run = 0; run < 12; run += 1) {
        const before = expo.requests.length;
        await dispatch({ push }, at(clock));
        if (expo.requests.length > before) attemptsAt.push(clock);
        // The scheduler's five-minute beat, sped past each backoff.
        const row = await delivery(id);
        clock =
          row.next_retry_at === null
            ? clock + 300
            : Math.max(clock + 1, (row.next_retry_at.getTime() - NOW.getTime()) / 1000);
      }

      // Five attempts, each no sooner than its backoff after the last.
      expect(attemptsAt).toHaveLength(MAX_DELIVERY_ATTEMPTS);
      for (let index = 1; index < attemptsAt.length; index += 1) {
        expect(attemptsAt[index]! - attemptsAt[index - 1]!).toBeGreaterThanOrEqual(
          RETRY_BACKOFF_SECONDS[index - 1]!,
        );
      }

      const row = await delivery(id);
      expect(row).toMatchObject({ status: 'failed', retry_count: MAX_DELIVERY_ATTEMPTS });
      expect(row.next_retry_at).toBeNull();
      expect(row.failure_reason).toBe('the push provider answered 503');

      // Terminal, and visible where the operator looks (OPERATIONS.md §4.2).
      expect(
        await count(
          `select count(*)::int as n from public.ops_undeliverable_notifications where id = $1`,
          [id],
        ),
      ).toBe(1);
    });

    it('after a partial success, sends again only what failed', async () => {
      await registerDevice(people[0]!, 'ExponentPushToken[one]');
      await registerDevice(people[1]!, 'ExponentPushToken[two]');
      await registerDevice(people[2]!, 'ExponentPushToken[three]');
      const ids = [
        await queue('push', people[0]!),
        await queue('push', people[1]!),
        await queue('push', people[2]!),
      ];
      // The second request of the first run fails; everything else is accepted.
      const expo = fakeExpo((call, request) => (call === 2 ? expoDown() : expoOk(request)));
      const push = expoPushAdapter({ fetch: expo.fetch });

      const first = await dispatch({ push }, NOW);
      expect(first).toMatchObject({ attempted: 3, sent: 2, failed: 1 });

      const tooEarly = await dispatch({ push }, at(30));
      expect(tooEarly.attempted).toBe(0);

      const retry = await dispatch({ push }, at(RETRY_BACKOFF_SECONDS[0] + 1));
      expect(retry).toMatchObject({ attempted: 1, sent: 1, failed: 0 });

      // Nothing more to do, however often the job runs from here.
      await dispatch({ push }, at(3600));
      await dispatch({ push }, at(7200));

      const accepted = new Map<string, number>();
      expo.requests.forEach((request, index) => {
        if (index === 1) return; // the one Expo refused
        for (const deliveryId of request.deliveryIds) {
          accepted.set(deliveryId, (accepted.get(deliveryId) ?? 0) + 1);
        }
      });
      expect(Object.fromEntries(accepted)).toEqual(
        Object.fromEntries(ids.map((deliveryId) => [deliveryId, 1])),
      );
      for (const deliveryId of ids) {
        const row = await delivery(deliveryId);
        expect(row.status).toBe('sent');
        expect(row.provider_message_id).toMatch(/^ticket-/);
      }
    });

    it('treats one accepted handset of two as sent, and does not resend to either', async () => {
      await registerDevice(people[0]!, 'ExponentPushToken[phone]');
      await registerDevice(people[0]!, 'ExponentPushToken[old-tablet]');
      const id = await queue('push', people[0]!);
      const expo = fakeExpo(
        () =>
          new Response(
            JSON.stringify({
              data: [
                { status: 'ok', id: 'ticket-phone' },
                { status: 'error', details: { error: 'DeviceNotRegistered' } },
              ],
            }),
            { status: 200 },
          ),
      );
      const push = expoPushAdapter({ fetch: expo.fetch });

      await dispatch({ push }, NOW);
      await dispatch({ push }, at(3600));

      expect(expo.requests).toHaveLength(1);
      expect(await delivery(id)).toMatchObject({
        status: 'sent',
        provider_message_id: 'ticket-phone',
      });
    });

    it('does not let people with no handset stop the channel for the people with one', async () => {
      /*
       * Seen on Staging on 2026-09-27: nobody there has a device registered,
       * so every push row fails with "no registered device" — and three of
       * them in a row tripped the channel cutoff meant for a provider that is
       * down. Every run attempted three rows and released the other 47, and
       * 1,723 push deliveries sat pending for four days. A person without a
       * handset says nothing about Expo.
       */
      await registerDevice(people[2]!, 'ExponentPushToken[has-a-phone]');
      for (let index = 0; index < 5; index += 1) await queue('push', people[0]!);
      const reachable = [await queue('push', people[2]!), await queue('push', people[2]!)];
      const expo = fakeExpo((_call, request) => expoOk(request));
      const push = expoPushAdapter({ fetch: expo.fetch });

      const summary = await dispatch({ push }, NOW);

      expect(summary).toMatchObject({ attempted: 7, sent: 2, failed: 5, released: 0 });
      for (const id of reachable) expect((await delivery(id)).status).toBe('sent');
    });
  });
});

describe('a state-changing request replayed with its key', () => {
  let owner: { employeeId: string; authUserId: string };
  let categoryId: string;
  let siteId: string;
  let customerOwner: string;

  beforeEach(async () => {
    owner = await createEmployee(pool, 'owner_admin');
    const { rows } = await pool.query<{ id: string }>(
      `insert into public.expense_categories (name) values ('דלק') returning id`,
    );
    categoryId = rows[0]!.id;
    const customerId = await createCustomer(pool);
    siteId = await createSite(pool, customerId);
    customerOwner = (await createCustomerUser(pool, customerId, 'primary_account_owner'))
      .authUserId;
  });

  const expense = { category_id: '', date: '2026-09-10', amount: '350.00', description: 'תדלוק' };

  it('returns the first answer and writes once — an expense, a money record', async () => {
    const key = randomUUID();
    const body = { ...expense, category_id: categoryId };

    const first = await api.post('/expenses', body, { as: owner.authUserId, idempotencyKey: key });
    const second = await api.post('/expenses', body, { as: owner.authUserId, idempotencyKey: key });

    expect(first.status).toBe(201);
    expect(second.status).toBe(first.status);
    expect(expectData<{ id: string }>(second).id).toBe(expectData<{ id: string }>(first).id);
    expect((second.body as { meta: { replayed?: boolean } }).meta.replayed).toBe(true);
    expect(await count(`select count(*)::int as n from public.expenses`)).toBe(1);
  });

  it('refuses the same key with a different body, and writes nothing more', async () => {
    const key = randomUUID();
    await api.post(
      '/expenses',
      { ...expense, category_id: categoryId },
      { as: owner.authUserId, idempotencyKey: key },
    );

    const changed = await api.post(
      '/expenses',
      { ...expense, category_id: categoryId, amount: '3500.00' },
      { as: owner.authUserId, idempotencyKey: key },
    );

    expect(changed.status).toBe(409);
    expect(errorCode(changed)).toBe('IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD');
    expect(await count(`select count(*)::int as n from public.expenses`)).toBe(1);
  });

  it('sent twice at the same moment, still writes once', async () => {
    const key = randomUUID();
    const body = { site_id: siteId, title: 'נזילה במטבח' };

    const answers = await Promise.all(
      Array.from({ length: 4 }, () =>
        api.post('/tickets', body, { as: customerOwner, idempotencyKey: key }),
      ),
    );

    // Each answer is the ticket, or "still in progress, try again" — never a
    // second ticket and never a server error.
    for (const answer of answers) expect([201, 409]).toContain(answer.status);
    const created = answers.filter((answer) => answer.status === 201);
    expect(created.length).toBeGreaterThanOrEqual(1);
    expect(new Set(created.map((answer) => expectData<{ id: string }>(answer).id)).size).toBe(1);
    for (const answer of answers.filter((it) => it.status === 409)) {
      expect(errorCode(answer)).toBe('CONFLICT');
    }
    expect(
      await count(`select count(*)::int as n from public.tickets where site_id = $1`, [siteId]),
    ).toBe(1);
  });

  it('treats a key past its expiry as unseen, not as a 500, until the prune removes it', async () => {
    /*
     * Found by agent F (offline) on 2026-09-27. A key stops being consulted at
     * its expiry but is deleted only by the daily prune, and in between the
     * claim collided with the expired row on the unique constraint, the
     * re-read ignored expired rows, and the request answered 500 — every
     * replay of that key, until 01:00. An expired key is now treated as
     * unseen: the request runs, once, and the expired row is replaced.
     */
    const key = randomUUID();
    const body = { ...expense, category_id: categoryId };
    const first = await api.post('/expenses', body, { as: owner.authUserId, idempotencyKey: key });
    expect(first.status).toBe(201);
    await pool.query(
      `update public.idempotency_keys
          set created_at = now() - interval '3 days', expires_at = now() - interval '1 hour'
        where key = $1`,
      [key],
    );

    // Four at once with the expired key: one runs, the rest replay or wait.
    const answers = await Promise.all(
      Array.from({ length: 4 }, () =>
        api.post('/expenses', body, { as: owner.authUserId, idempotencyKey: key }),
      ),
    );

    for (const answer of answers) {
      expect([201, 409], JSON.stringify(answer.body).slice(0, 200)).toContain(answer.status);
    }
    const created = answers.filter((answer) => answer.status === 201);
    expect(new Set(created.map((answer) => expectData<{ id: string }>(answer).id)).size).toBe(1);
    expect(await count(`select count(*)::int as n from public.expenses`)).toBe(2);

    // And from here the key is live again: a replay is a replay.
    const replay = await api.post('/expenses', body, { as: owner.authUserId, idempotencyKey: key });
    expect(replay.status).toBe(201);
    expect((replay.body as { meta: { replayed?: boolean } }).meta.replayed).toBe(true);
    expect(await count(`select count(*)::int as n from public.expenses`)).toBe(2);
  });
});

describe('which writes carry a key', () => {
  it('requires an Idempotency-Key on every create, or names why one is not needed', () => {
    /*
     * API_CONTRACTS.md section 5: an Idempotency-Key on anything that creates
     * a financial or business-critical record. The writes below are the ones
     * the router does not hold to it, each because repeating it changes
     * nothing: it sets a state that is already set, or upserts by a natural
     * key. A new POST that is neither must say so here, or carry the key.
     */
    const REPEATABLE_BY_NATURE: Readonly<Record<string, string>> = {
      'POST /tickets/:id/attachments/:attachmentId/confirm':
        'marks one upload as arrived; a second confirm finds it arrived',
      'POST /device-tokens': 'upserts the handset by its token, which is unique',
      'POST /device-tokens/revoke': 'stamps revoked_at once; a second call finds it revoked',
      'POST /notifications/:id/read': 'keeps the first read time; a repeat changes nothing',
      'POST /notifications/read': 'marks unread ones read; a repeat finds none unread',
      // B3 (routes/mfa.ts): a stored replay would keep a second, plain-text
      // copy of the recovery codes in idempotency_keys.
      'POST /me/mfa/recovery-codes':
        'shows ten codes once and voids any earlier set; a stored replay would copy the codes into idempotency_keys in plain text',
      'POST /me/mfa/recovery': 'spends one recovery code; a repeat finds the code spent',
    };

    const unkeyed = allRoutes
      .filter((route) => route.method === 'POST' && route.idempotent !== true)
      .map((route) => `${route.method} ${route.pattern}`)
      .filter((route) => !(route in REPEATABLE_BY_NATURE));

    expect(unkeyed).toEqual([]);
    for (const route of Object.keys(REPEATABLE_BY_NATURE)) {
      const [method, pattern] = route.split(' ');
      expect(
        allRoutes.some((it) => it.method === method && it.pattern === pattern),
        `${route} no longer exists`,
      ).toBe(true);
    }
  });
});
