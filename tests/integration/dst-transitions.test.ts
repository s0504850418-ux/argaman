import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { Pool } from 'pg';

import { rollVisitWindow, sweepSosReminders } from '@argaman/server-core';
import type { Database } from '@argaman/server-core';

import { createTestApi, expectData, pgDatabase } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  createCustomer,
  createEmployee,
  createSite,
  createSitePlan,
  createSosRequest,
  createVisit,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * Israel's clock changes against the database, with the clock injected.
 *
 * The pure half is `tests/unit/dst-transitions.test.ts`. This half is what
 * only a database can get wrong: a date boundary drawn in SQL. Staging's
 * sessions run in UTC (`show timezone` is `UTC`, and pg_cron's timezone is
 * GMT — read 2026-09-27), while the embedded test server takes this machine's
 * timezone, which is Jerusalem. A query that leans on the session's timezone
 * therefore passes here and is wrong on Staging, between 00:00 and 03:00
 * Israel time. So every request in this file runs through a pool whose
 * sessions are pinned to UTC, the way the deployed function's are.
 *
 *   * Fall back: 2026-10-25 02:00 summer time becomes 01:00 winter time
 *     (the instant 2026-10-24T23:00:00Z); 01:00-01:59 happens twice.
 *   * Spring forward: 2027-03-26 02:00 winter time becomes 03:00 summer time
 *     (2027-03-26T00:00:00Z); 02:00-02:59 never happens.
 */

let pool: Pool;
let utcPool: Pool;
let database: Database;
let api: TestApi;

let owner: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let customerId: string;
let siteId: string;
let planId: string;

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  utcPool = new Pool({
    connectionString: inject('databaseUrl'),
    max: 4,
    options: '-c TimeZone=UTC',
  });
  database = pgDatabase(utcPool);
  api = createTestApi(utcPool);
});

afterAll(async () => {
  await utcPool.end();
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
  owner = await createEmployee(pool, 'owner_admin');
  technician = await createEmployee(pool, 'technician');
  customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Bakery branch');
  planId = await createSitePlan(pool, siteId, owner.employeeId, { validFrom: '2026-01-01' });
});

describe('the sessions this file runs in', () => {
  it('are UTC, as on Staging', async () => {
    const { rows } = await utcPool.query<{ tz: string }>(
      `select current_setting('TimeZone') as tz`,
    );
    expect(rows[0]!.tz).toBe('UTC');
  });
});

describe('SQL date boundaries read the business day, not the database day', () => {
  it("names today's visit, not yesterday's, as the site's next visit at 00:30 in Jerusalem", async () => {
    // 22:30 UTC on 15 January 2030 is 00:30 on the 16th in Jerusalem. The
    // visit on the 15th is yesterday's; the next visit is the 16th. With
    // `current_date` the database answered with its own date instead.
    const now = new Date('2030-01-15T22:30:00Z');
    await createVisit(pool, siteId, planId, { scheduledDate: '2030-01-15' });
    await createVisit(pool, siteId, planId, { scheduledDate: '2030-01-16' });

    const customer = expectData<{ sites: { id: string; next_visit_date: string | null }[] }>(
      await api.get(`/customers/${customerId}`, { as: owner.authUserId, now }),
    );
    expect(customer.sites.find((site) => site.id === siteId)?.next_visit_date).toBe('2030-01-16');
  });

  it('puts a charge issued at 00:30 on 1 November in November when a site lists its charges by month', async () => {
    const insertCharge = async (periodStart: string, periodEnd: string, createdAt: string) => {
      const { rows } = await pool.query<{ id: string }>(
        `insert into public.charges
           (site_id, charge_type, source_id, amount, vat_amount, plan_snapshot,
            billing_period_start, billing_period_end, created_at)
         values ($1, 'plan_monthly', $2, 2400, 432, '{}'::jsonb, $3::date, $4::date, $5::timestamptz)
         returning id`,
        [siteId, planId, periodStart, periodEnd, createdAt],
      );
      return rows[0]!.id;
    };
    // 23:30 on 31 October in Jerusalem (winter time), and 00:30 on 1 November.
    const october = await insertCharge('2026-10-01', '2026-10-31', '2026-10-31T21:30:00Z');
    const november = await insertCharge('2026-11-01', '2026-11-30', '2026-10-31T22:30:00Z');

    const list = async (from: string, to: string) =>
      expectData<{ items: { id: string }[] }>(
        await api.get(`/sites/${siteId}/charges?from=${from}&to=${to}`, {
          as: owner.authUserId,
          now: new Date('2026-11-05T10:00:00Z'),
        }),
      ).items.map((item) => item.id);

    expect(await list('2026-11-01', '2026-11-30')).toEqual([november]);
    expect(await list('2026-10-01', '2026-10-31')).toEqual([october]);
  });

  it('files a visit into the quota month it started in by the Jerusalem calendar', async () => {
    const completed = async (scheduledDate: string, start: string, end: string) => {
      const visitId = await createVisit(pool, siteId, planId, { scheduledDate });
      await utcPool.query(
        `update public.visits
            set status = 'completed', actual_start_at = $2::timestamptz, actual_end_at = $3::timestamptz
          where id = $1`,
        [visitId, start, end],
      );
      const { rows } = await utcPool.query<{ period_start: string; minutes: number }>(
        `select period_start, minutes from public.quota_ledger_entries where visit_id = $1`,
        [visitId],
      );
      return rows[0];
    };

    // 23:30 on 31 October, and 00:30 on 1 November, Jerusalem (winter time).
    expect(await completed('2026-10-31', '2026-10-31T21:30:00Z', '2026-10-31T22:00:00Z')).toEqual({
      period_start: '2026-10-01',
      minutes: 30,
    });
    expect(await completed('2026-11-01', '2026-10-31T22:30:00Z', '2026-10-31T23:00:00Z')).toEqual({
      period_start: '2026-11-01',
      minutes: 30,
    });
    // 00:30 to 03:30 on the fall-back night is four real hours of quota, not three.
    expect(await completed('2026-10-25', '2026-10-24T21:30:00Z', '2026-10-25T01:30:00Z')).toEqual({
      period_start: '2026-10-01',
      minutes: 240,
    });
    // 00:30 to 03:30 on the spring-forward night is two.
    expect(await completed('2027-03-26', '2027-03-25T22:30:00Z', '2027-03-26T00:30:00Z')).toEqual({
      period_start: '2027-03-01',
      minutes: 120,
    });
  });

  it('stores audit entries as instants and files both 01:30s of 25 October under that day', async () => {
    for (const occurredAt of ['2026-10-24T22:30:00Z', '2026-10-24T23:30:00Z']) {
      await pool.query(
        `insert into public.audit_log (action, entity_type, entity_id, occurred_at)
         values ('dst.check', 'sites', $1, $2::timestamptz)`,
        [siteId, occurredAt],
      );
    }
    const read = async (from: string, to: string) =>
      expectData<{ items: { occurred_at: string }[] }>(
        await api.get(`/audit-log?action=dst.check&from=${from}&to=${to}`, {
          as: owner.authUserId,
          now: new Date('2026-10-26T10:00:00Z'),
        }),
      ).items.map((item) => item.occurred_at);

    // Newest first, by the real order, though the wall clock read 01:30 both times.
    expect(await read('2026-10-25', '2026-10-25')).toEqual([
      '2026-10-24T23:30:00.000Z',
      '2026-10-24T22:30:00.000Z',
    ]);
    expect(await read('2026-10-24', '2026-10-24')).toEqual([]);
  });
});

describe('SOS reminders across the repeated hour', () => {
  it('sends minute 5, 10, 15… once each, none twice and none skipped, while the clock reads 01:xx twice', async () => {
    // A site with night coverage: its window is open on Sunday night.
    const { rows: terms } = await pool.query<{ id: string }>(
      `insert into public.site_contract_terms (site_id, night_coverage, valid_from, created_by_employee_id)
       values ($1, true, '2026-01-01', $2) returning id`,
      [siteId, owner.employeeId],
    );
    const sosId = await createSosRequest(pool, siteId, technician.employeeId);
    const start = new Date('2026-10-24T22:40:00Z'); // 01:40 summer time, Sunday 25 October
    await pool.query(
      `update public.sos_requests
          set requested_at = $2::timestamptz, commitment_starts_at = $2::timestamptz,
              arrival_target_at = $2::timestamptz + interval '3 hours', contract_terms_id = $3
        where id = $1`,
      [sosId, start.toISOString(), terms[0]!.id],
    );

    // Swept every minute for two real hours, and twice in each minute, as a
    // late or doubled cron call would.
    for (let minute = 0; minute <= 120; minute += 1) {
      const now = new Date(start.getTime() + minute * 60_000);
      await sweepSosReminders(database, { now });
      await sweepSosReminders(database, { now: new Date(now.getTime() + 20_000) });
    }

    const { rows } = await pool.query<{ detail: string; occurred_at: Date }>(
      `select detail, occurred_at from public.sos_escalation_log
        where sos_request_id = $1 and event_type = 'reminder_sent' order by occurred_at`,
      [sosId],
    );
    expect(rows.map((row) => row.detail)).toEqual(
      Array.from({ length: 24 }, (_, index) => `דקה ${String((index + 1) * 5)}`),
    );
    // Each slot five real minutes after the one before, across the change.
    for (let index = 1; index < rows.length; index += 1) {
      expect(rows[index]!.occurred_at.getTime() - rows[index - 1]!.occurred_at.getTime()).toBe(
        5 * 60_000,
      );
    }
  });
});

describe('the daily visit roll on both nights', () => {
  async function addWeeklySundayPattern(): Promise<void> {
    await pool.query(
      `insert into public.recurring_visit_patterns
         (site_plan_id, frequency, day_of_week, start_time_local, duration_minutes,
          anchor_date, interval_days, active)
       values ($1, 'weekly', 0, '09:00', 180, '2026-10-04'::date, null, true)`,
      [planId],
    );
  }

  it('rolls from each business date once — a second run the same business day creates nothing', async () => {
    await addWeeklySundayPattern();

    const runs: { at: string; from: string; to: string; created: number }[] = [];
    for (const at of [
      '2026-10-24T01:00:00Z', // the schedule's 01:00 UTC: 04:00 summer time
      '2026-10-24T22:00:00Z', // the first 01:00 on the 25th, summer time
      '2026-10-24T23:00:00Z', // the second 01:00 on the 25th, winter time
      '2026-10-25T01:00:00Z', // the schedule's run that day: 03:00 winter time
      '2026-10-26T01:00:00Z',
      '2027-03-25T01:00:00Z',
      '2027-03-26T01:00:00Z', // 04:00 summer time, the night the clock jumped
      '2027-03-27T01:00:00Z',
    ]) {
      const outcome = await rollVisitWindow(database, { now: new Date(at) });
      runs.push({ at, from: outcome.from, to: outcome.to, created: outcome.visits_created });
    }

    expect(runs.map((run) => run.from)).toEqual([
      '2026-10-24',
      '2026-10-25',
      '2026-10-25',
      '2026-10-25',
      '2026-10-26',
      '2027-03-25',
      '2027-03-26',
      '2027-03-27',
    ]);
    // The same business day again: nothing new, whichever 01:00 it was.
    expect(runs[2]!.created).toBe(0);
    expect(runs[3]!.created).toBe(0);

    const { rows } = await pool.query<{ total: string; distinct_dates: string }>(
      `select count(*)::text as total, count(distinct scheduled_date)::text as distinct_dates
         from public.visits where site_id = $1 and deleted_at is null`,
      [siteId],
    );
    expect(Number(rows[0]!.total)).toBeGreaterThan(0);
    expect(rows[0]!.total).toBe(rows[0]!.distinct_dates);
    // Every visit is on a Sunday (the pattern's day), never a Friday.
    const { rows: weekdays } = await pool.query<{ dow: number }>(
      `select distinct extract(dow from scheduled_date)::int as dow from public.visits where site_id = $1`,
      [siteId],
    );
    expect(weekdays.map((row) => row.dow)).toEqual([0]);
  });
});
