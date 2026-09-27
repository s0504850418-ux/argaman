import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { MAX_DELIVERY_ATTEMPTS } from '@argaman/business-rules';
import {
  JOB_EXPECTATIONS,
  JOB_NAMES,
  NoRegisteredDeviceError,
  deepHealth,
  dispatchNotifications,
  withJobRun,
} from '@argaman/server-core';
import type { Database, JobName } from '@argaman/server-core';

import { pgDatabase } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import { createCustomer, createEmployee, createSite, truncateAll } from '../helpers/factories.ts';

/**
 * The deep health check (`packages/server-core/src/health.ts`), which
 * `GET /health/deep` serves to an uptime monitor.
 *
 * Every signal it reports is produced here the way production produces it —
 * job runs through `withJobRun`, an exhausted delivery through the real
 * dispatcher — and read back through the report. The last case holds the
 * rule that makes it safe to give a third party: nothing personal and nothing
 * secret in it.
 */

let pool: Pool;
let database: Database;
let technician: { employeeId: string; authUserId: string };
let eventId: string;

const minutesAgo = (now: Date, minutes: number) => new Date(now.getTime() - minutes * 60_000);

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  database = pgDatabase(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
  technician = await createEmployee(pool, 'technician');
  const siteId = await createSite(pool, await createCustomer(pool, 'מאפיית השכונה'));
  const { rows } = await pool.query<{ id: string }>(
    `insert into public.business_events
       (event_type, related_entity_type, related_entity_id, site_id, payload)
     values ('technician_en_route', 'visits', gen_random_uuid(), $1, '{}'::jsonb)
     returning id`,
    [siteId],
  );
  eventId = rows[0]!.id;
});

/** A finished run of `name` that started `minutes` ago. */
async function ran(
  name: JobName,
  minutes: number,
  status: 'succeeded' | 'failed' | 'running',
): Promise<void> {
  const now = new Date();
  await pool.query(
    `insert into public.job_runs (job_name, started_at, finished_at, status, failure_reason)
     values ($1, $2::timestamptz, case when $3 = 'running' then null else $2::timestamptz end,
             $3, case when $3 = 'failed' then 'boom' else null end)`,
    [name, minutesAgo(now, minutes).toISOString(), status],
  );
}

/** Every job succeeded a minute ago: the healthy baseline. */
async function allJobsJustRan(): Promise<void> {
  for (const name of Object.keys(JOB_EXPECTATIONS) as JobName[]) {
    await withJobRun(database, { jobName: name }, () => Promise.resolve({}));
  }
}

async function queue(channel: 'push' | 'in_app' | 'whatsapp', minutesOld = 0): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into public.notification_deliveries
       (business_event_id, recipient_type, recipient_employee_id, channel, title, body, created_at)
     values ($1, 'employee', $2, $3::public.notification_channel,
             'טכנאי בדרך', 'יוסי כהן יגיע בעוד חצי שעה', now() - make_interval(mins => $4))
     returning id`,
    [eventId, technician.employeeId, channel, minutesOld],
  );
  return rows[0]!.id;
}

async function exhaust(id: string, reason: string): Promise<void> {
  await pool.query(
    `update public.notification_deliveries
        set status = 'failed', retry_count = $2, next_retry_at = null, failure_reason = $3
      where id = $1`,
    [id, MAX_DELIVERY_ATTEMPTS, reason],
  );
}

const check = () => deepHealth(database, { channels: ['in_app', 'push'] });

describe('the database and the schema', () => {
  it('answers, and says how long a trivial query took', async () => {
    const report = await check();

    expect(report.database.reachable).toBe(true);
    expect(report.database.latency_ms).toBeGreaterThanOrEqual(0);
    // Nothing records migrations in the integration database; Supabase does.
    expect(report.schema.latest_migration).toBeNull();
  });
});

describe('the scheduled jobs', () => {
  it('is ok when every job succeeded within its schedule', async () => {
    await allJobsJustRan();

    const report = await check();

    expect(report.problems).toEqual([]);
    expect(report.status).toBe('ok');
    for (const name of Object.keys(JOB_EXPECTATIONS) as JobName[]) {
      expect(report.jobs[name]).toMatchObject({ stale: false, last_run_failed: false });
      expect(report.jobs[name].minutes_since_success).toBeLessThanOrEqual(1);
    }
  });

  it('calls a job that never ran stale — a fresh environment with no schedule', async () => {
    const report = await check();

    expect(report.status).toBe('degraded');
    for (const name of Object.keys(JOB_EXPECTATIONS)) {
      expect(report.problems).toContain(`job_stale:${name}`);
    }
  });

  it('calls the five-minute job stale after three missed beats, the daily one after a day and two hours', async () => {
    await allJobsJustRan();
    await pool.query(`delete from public.job_runs where job_name in ($1, $2)`, [
      JOB_NAMES.NOTIFICATION_DISPATCH,
      JOB_NAMES.VISIT_ROLL,
    ]);
    await ran(JOB_NAMES.NOTIFICATION_DISPATCH, 25, 'succeeded');
    await ran(JOB_NAMES.VISIT_ROLL, 25 * 60, 'succeeded');

    const report = await check();

    expect(report.jobs[JOB_NAMES.NOTIFICATION_DISPATCH].stale).toBe(true);
    // Twenty-five hours: late, not yet stale.
    expect(report.jobs[JOB_NAMES.VISIT_ROLL].stale).toBe(false);
    expect(report.problems).toEqual([`job_stale:${JOB_NAMES.NOTIFICATION_DISPATCH}`]);

    await pool.query(`delete from public.job_runs where job_name = $1`, [JOB_NAMES.VISIT_ROLL]);
    await ran(JOB_NAMES.VISIT_ROLL, 27 * 60, 'succeeded');
    expect((await check()).problems).toContain(`job_stale:${JOB_NAMES.VISIT_ROLL}`);
  });

  it('reports a job whose latest run failed, even with an older success', async () => {
    await allJobsJustRan();
    await withJobRun(database, { jobName: JOB_NAMES.SOS_REMINDERS }, () =>
      Promise.reject(new Error('connection reset')),
    );

    const report = await check();

    expect(report.jobs[JOB_NAMES.SOS_REMINDERS]).toMatchObject({
      stale: false,
      last_run_failed: true,
    });
    expect(report.problems).toEqual([`job_failed:${JOB_NAMES.SOS_REMINDERS}`]);
  });

  it('reports a run that started over an hour ago and never finished — a crash', async () => {
    await allJobsJustRan();
    await ran(JOB_NAMES.MAINTENANCE, 90, 'running');

    const report = await check();

    expect(report.jobs[JOB_NAMES.MAINTENANCE].stuck_runs).toBe(1);
    expect(report.problems).toEqual([`job_stuck:${JOB_NAMES.MAINTENANCE}`]);
  });
});

describe('the notification queue', () => {
  beforeEach(allJobsJustRan);

  it('shows a delivery the worker gave up on, through the real dispatcher', async () => {
    const id = await queue('push');
    const down = { send: () => Promise.reject(new Error('the push provider answered 503')) };

    let at = new Date();
    for (let attempt = 0; attempt < MAX_DELIVERY_ATTEMPTS; attempt += 1) {
      await dispatchNotifications(database, { adapters: { push: down }, now: at });
      at = new Date(at.getTime() + 2 * 3_600_000);
    }
    const { rows } = await pool.query<{ status: string; next_retry_at: Date | null }>(
      `select status::text as status, next_retry_at from public.notification_deliveries where id = $1`,
      [id],
    );
    expect(rows[0]).toEqual({ status: 'failed', next_retry_at: null });

    const report = await check();

    expect(report.notifications).toMatchObject({
      failed_last_24h: 1,
      undeliverable_last_24h: 1,
      undeliverable_no_device_last_24h: 0,
    });
    expect(report.problems).toEqual(['notifications_undeliverable']);
    expect(report.status).toBe('degraded');
  });

  it('counts a retry in progress without calling it a problem', async () => {
    const id = await queue('push');
    await pool.query(
      `update public.notification_deliveries
          set status = 'failed', retry_count = 1, next_retry_at = now() + interval '1 minute',
              failure_reason = 'the push provider answered 503'
        where id = $1`,
      [id],
    );

    const report = await check();

    expect(report.notifications).toMatchObject({ failed_last_24h: 1, undeliverable_last_24h: 0 });
    expect(report.status).toBe('ok');
  });

  it('reports, and does not alarm on, a person with no handset', async () => {
    await exhaust(await queue('push'), new NoRegisteredDeviceError().message);

    const report = await check();

    expect(report.notifications).toMatchObject({
      undeliverable_last_24h: 1,
      undeliverable_no_device_last_24h: 1,
    });
    expect(report.status).toBe('ok');
  });

  it('calls a queue that is not draining a backlog, on the channels it sends on', async () => {
    await queue('push', 45);
    await queue('in_app', 5);
    // WhatsApp has no adapter: its rows wait by design and are only counted.
    await queue('whatsapp', 600);

    const report = await check();

    expect(report.notifications).toMatchObject({ pending_overdue: 1, pending_unconfigured: 1 });
    expect(report.problems).toEqual(['notifications_backlog']);
  });
});

describe('what the report may carry', () => {
  it('holds no name, message, recipient, reason, key or address', async () => {
    const id = await queue('push');
    await exhaust(id, 'provider said: token ExponentPushToken[abc] for יוסי כהן rejected');
    await withJobRun(database, { jobName: JOB_NAMES.SOS_REMINDERS }, () =>
      Promise.reject(new Error('password=hunter2 at db.internal')),
    );

    const text = JSON.stringify(await check());

    for (const forbidden of [
      technician.employeeId,
      id,
      eventId,
      'יוסי',
      'טכנאי בדרך',
      'ExponentPushToken',
      'hunter2',
      'db.internal',
      'מאפיית',
    ]) {
      expect(text).not.toContain(forbidden);
    }
  });
});
