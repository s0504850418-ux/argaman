import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { rollVisitWindow } from '@argaman/server-core';
import type { Database } from '@argaman/server-core';

import { pgDatabase } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  createCustomer,
  createEmployee,
  createSite,
  createSitePlan,
  createTicket,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * The daily roll of the six-month window (DECISIONS.md section 24).
 *
 * `rollVisitWindow` is what `POST /scheduling/generate` always did, lifted
 * out of the route so the maintenance job can call it without a person. Doc 2
 * section 11 asks that a scheduled job be safe to run twice; the generator's
 * determinism and idempotence are proven in `scheduling.test.ts`, so the
 * cases here are about the roll itself: it reaches every active site, it
 * creates nothing the second time, and a frozen or cancelled site is left
 * alone.
 */

let pool: Pool;
let database: Database;
let ownerAdmin: { employeeId: string; authUserId: string };

function today(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
}

async function addPattern(sitePlanId: string): Promise<void> {
  await pool.query(
    `insert into public.recurring_visit_patterns
       (site_plan_id, frequency, day_of_week, start_time_local, duration_minutes,
        anchor_date, interval_days, active)
     values ($1, 'weekly', 0, '09:00', 180, $2::date, null, true)`,
    [sitePlanId, today()],
  );
}

async function visitCount(siteId: string): Promise<number> {
  const { rows } = await pool.query<{ count: string }>(
    `select count(*)::text as count from public.visits where site_id = $1 and deleted_at is null`,
    [siteId],
  );
  return Number(rows[0]!.count);
}

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  database = pgDatabase(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
  ownerAdmin = await createEmployee(pool, 'owner_admin');
});

describe('rollVisitWindow', () => {
  it('fills six months for every active site, and nothing more on the second run', async () => {
    const customerId = await createCustomer(pool);
    const siteA = await createSite(pool, customerId, 'A');
    const siteB = await createSite(pool, customerId, 'B');
    await addPattern(await createSitePlan(pool, siteA, ownerAdmin.employeeId));
    await addPattern(await createSitePlan(pool, siteB, ownerAdmin.employeeId));

    const first = await rollVisitWindow(database, { now: new Date() });

    expect(first.sites).toBe(2);
    // The plan's monthly count is the basis (owner instruction, 2026-09-24):
    // four a month on a weekly pattern, never a fifth, in every month the
    // six-month window fully covers.
    const { rows } = await pool.query<{ month: string; visits: number }>(
      `select to_char(scheduled_date, 'YYYY-MM') as month, count(*)::int as visits
         from public.visits where site_id = $1 and status <> 'cancelled'
        group by 1 order by 1`,
      [siteA],
    );
    expect(rows.length).toBeGreaterThanOrEqual(6);
    for (const row of rows) expect(row.visits).toBeLessThanOrEqual(4);
    for (const row of rows.slice(1, -1)) expect(row.visits).toBe(4);
    expect(first.visits_created).toBe(2 * (await visitCount(siteA)));

    const second = await rollVisitWindow(database, { now: new Date() });
    expect(second.visits_created).toBe(0);
    expect(second.sites).toBe(2);
  });

  it('leaves a frozen or cancelled site alone', async () => {
    const customerId = await createCustomer(pool);
    const frozen = await createSite(pool, customerId, 'Frozen');
    await pool.query(`update public.sites set status = 'frozen' where id = $1`, [frozen]);
    await addPattern(await createSitePlan(pool, frozen, ownerAdmin.employeeId));

    const outcome = await rollVisitWindow(database, { now: new Date() });

    expect(outcome.sites).toBe(0);
    expect(await visitCount(frozen)).toBe(0);
  });

  it('can be narrowed to one site, which is what the office button does', async () => {
    const customerId = await createCustomer(pool);
    const siteA = await createSite(pool, customerId, 'A');
    const siteB = await createSite(pool, customerId, 'B');
    await addPattern(await createSitePlan(pool, siteA, ownerAdmin.employeeId));
    await addPattern(await createSitePlan(pool, siteB, ownerAdmin.employeeId));

    const outcome = await rollVisitWindow(database, { now: new Date(), siteId: siteB });

    expect(outcome.sites).toBe(1);
    expect(await visitCount(siteA)).toBe(0);
    expect(await visitCount(siteB)).toBeGreaterThan(0);
  });
});

describe('a month over its count', () => {
  it('withdraws the generated surplus, latest first, and leaves a visit with a ticket alone', async () => {
    /*
     * The old fourteen-day cadence left three visits in some months of a
     * two-visit plan. The roll now withdraws what it generated beyond the
     * count — still scheduled, in the future, no ticket — with the reason on
     * the visit, and never touches a visit somebody is working on.
     */
    const customerId = await createCustomer(pool);
    const site = await createSite(pool, customerId, 'Surplus');
    const planId = await createSitePlan(pool, site, ownerAdmin.employeeId, { visitsPerMonth: 2 });
    await addPattern(planId);
    const { rows: patterns } = await pool.query<{ id: string }>(
      `select id from public.recurring_visit_patterns where site_plan_id = $1`,
      [planId],
    );

    // Three generated visits in a month two months ahead: the 1st, 15th and 29th pattern.
    const month = new Date();
    month.setUTCMonth(month.getUTCMonth() + 2, 1);
    const ym = month.toISOString().slice(0, 7);
    const ids: string[] = [];
    for (const day of ['01', '15', '28']) {
      const { rows } = await pool.query<{ id: string }>(
        `insert into public.visits
           (site_id, site_plan_id, generated_from_pattern_id, scheduled_date,
            scheduled_start_time, planned_duration_minutes, status)
         values ($1, $2, $3, $4::date, '09:00', 180, 'scheduled') returning id`,
        [site, planId, patterns[0]!.id, `${ym}-${day}`],
      );
      ids.push(rows[0]!.id);
    }

    await rollVisitWindow(database, { now: new Date() });

    const { rows } = await pool.query<{ id: string; status: string; reason: string | null }>(
      `select id, status::text as status, cancelled_reason as reason
         from public.visits where id = any($1::uuid[]) order by scheduled_date`,
      [ids],
    );
    expect(rows.map((row) => row.status)).toEqual(['scheduled', 'scheduled', 'cancelled']);
    expect(rows[2]!.reason).toBe('חורג ממספר הביקורים החודשי של המסלול');

    const { rows: months } = await pool.query<{ visits: number }>(
      `select count(*)::int as visits from public.visits
        where site_id = $1 and status <> 'cancelled' and to_char(scheduled_date, 'YYYY-MM') = $2`,
      [site, ym],
    );
    expect(months[0]!.visits).toBe(2);
  });

  it('does not withdraw a visit that has a ticket on it', async () => {
    const customerId = await createCustomer(pool);
    const site = await createSite(pool, customerId, 'Ticketed');
    const planId = await createSitePlan(pool, site, ownerAdmin.employeeId, { visitsPerMonth: 1 });
    await addPattern(planId);
    const { rows: patterns } = await pool.query<{ id: string }>(
      `select id from public.recurring_visit_patterns where site_plan_id = $1`,
      [planId],
    );
    const month = new Date();
    month.setUTCMonth(month.getUTCMonth() + 2, 1);
    const ym = month.toISOString().slice(0, 7);
    const ids: string[] = [];
    for (const day of ['05', '20']) {
      const { rows } = await pool.query<{ id: string }>(
        `insert into public.visits
           (site_id, site_plan_id, generated_from_pattern_id, scheduled_date,
            scheduled_start_time, planned_duration_minutes, status)
         values ($1, $2, $3, $4::date, '09:00', 180, 'scheduled') returning id`,
        [site, planId, patterns[0]!.id, `${ym}-${day}`],
      );
      ids.push(rows[0]!.id);
    }
    // The later one — the one the roll would withdraw first — carries a ticket.
    await createTicket(pool, site, {
      visitId: ids[1]!,
      createdByEmployeeId: ownerAdmin.employeeId,
    });

    await rollVisitWindow(database, { now: new Date() });

    const { rows } = await pool.query<{ status: string }>(
      `select status::text as status from public.visits where id = any($1::uuid[]) order by scheduled_date`,
      [ids],
    );
    // Over the count by one, but the only candidate without a ticket is the
    // earlier visit, which the roll withdraws instead.
    expect(rows.map((row) => row.status)).toEqual(['cancelled', 'scheduled']);
  });
});

describe('a plan version that ends, and the one that follows', () => {
  it('generates each version only inside its own dates', async () => {
    const customerId = await createCustomer(pool);
    const site = await createSite(pool, customerId, 'Changing');
    // Fixed rather than real-time: with a real `new Date()`, this test's
    // window before `boundary` shrinks to nothing whenever the suite happens
    // to run within a few days of a real month's end, and a weekly pattern
    // may then land no visit in it at all. "Now" is the 10th, the boundary
    // the 1st of the next month — three weeks of runway either side.
    const now = new Date('2026-09-10T09:00:00.000Z');
    const boundary = '2026-10-01';
    const oldPlan = await createSitePlan(pool, site, ownerAdmin.employeeId, {
      validFrom: '2026-01-01',
      validTo: boundary,
      visitsPerMonth: 4,
    });
    const newPlan = await createSitePlan(pool, site, ownerAdmin.employeeId, {
      validFrom: boundary,
      visitsPerMonth: 2,
    });
    // Not addPattern(): its anchor_date is real-today, which would reopen the
    // same narrow-window problem the fixed `now` above avoids.
    for (const plan of [oldPlan, newPlan]) {
      await pool.query(
        `insert into public.recurring_visit_patterns
           (site_plan_id, frequency, day_of_week, start_time_local, duration_minutes,
            anchor_date, interval_days, active)
         values ($1, 'weekly', 0, '09:00', 180, '2026-01-01'::date, null, true)`,
        [plan],
      );
    }

    const outcome = await rollVisitWindow(database, { now });
    expect(outcome.sites).toBe(1);

    const { rows } = await pool.query<{ plan: string; first: string; last: string }>(
      `select site_plan_id as plan, min(scheduled_date)::text as first, max(scheduled_date)::text as last
         from public.visits where site_id = $1 and status <> 'cancelled' group by 1`,
      [site],
    );
    const byPlan = new Map(rows.map((row) => [row.plan, row]));
    expect(byPlan.get(oldPlan)!.last < boundary).toBe(true);
    expect(byPlan.get(newPlan)!.first >= boundary).toBe(true);

    // Under the new version, two a month.
    const { rows: months } = await pool.query<{ visits: number }>(
      `select count(*)::int as visits from public.visits
        where site_plan_id = $1 and status <> 'cancelled'
        group by to_char(scheduled_date, 'YYYY-MM')`,
      [newPlan],
    );
    for (const month of months) expect(month.visits).toBeLessThanOrEqual(2);
  });
});
