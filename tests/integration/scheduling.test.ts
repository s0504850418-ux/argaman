import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  createCustomer,
  createCustomerUser,
  createEmployee,
  createSite,
  createSitePlan,
  createVisit,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * Filling the rolling six-month window.
 *
 * Doc 2 section 11 requires every scheduled job to be safe to run twice, and
 * this is the one that matters most: it runs on a timer, on every plan change,
 * and by hand. A second run that duplicated the calendar would send two
 * technicians to the same kitchen.
 *
 * The generator itself is covered by the unit suite. What is proven here is
 * the part that touches the database — that it writes what it says it writes,
 * that it does not write it twice, and that it never reaches a site the caller
 * may not touch.
 */

interface GenerationResult {
  from: string;
  to: string;
  sites: number;
  visits_created: number;
  per_site: { siteId: string; created: number }[];
}

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };

let siteId: string;
let planId: string;

function today(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
}

function plusDays(days: number): string {
  const [year, month, day] = today().split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

async function addPattern(
  sitePlanId: string,
  options: {
    frequency?: 'weekly' | 'biweekly' | 'custom';
    dayOfWeek?: number;
    intervalDays?: number | null;
    anchorDate?: string;
    active?: boolean;
  } = {},
): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into public.recurring_visit_patterns
       (site_plan_id, frequency, day_of_week, start_time_local, duration_minutes,
        anchor_date, interval_days, active)
     values ($1, $2, $3, '09:00', 180, $4::date, $5, $6)
     returning id`,
    [
      sitePlanId,
      options.frequency ?? 'weekly',
      options.dayOfWeek ?? 0,
      options.anchorDate ?? today(),
      options.intervalDays ?? null,
      options.active ?? true,
    ],
  );
  return rows[0]!.id;
}

async function visitCount(site: string): Promise<number> {
  const { rows } = await pool.query<{ count: string }>(
    `select count(*)::text as count from public.visits where site_id = $1 and deleted_at is null`,
    [site],
  );
  return Number(rows[0]!.count);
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

  ownerAdmin = await createEmployee(pool, 'owner_admin');
  officeStaff = await createEmployee(pool, 'office_staff');
  technician = await createEmployee(pool, 'technician');

  const customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Bakery branch');
  planId = await createSitePlan(pool, siteId, ownerAdmin.employeeId, { validFrom: '2026-01-01' });
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
});

describe('POST /scheduling/generate', () => {
  it('fills six months forward from the pattern', async () => {
    await addPattern(planId, { frequency: 'weekly', dayOfWeek: 0 });

    const result = expectData<GenerationResult>(
      await api.post('/scheduling/generate', { site_id: siteId }, { as: officeStaff.authUserId }),
    );

    expect(result.visits_created).toBeGreaterThan(20);
    expect(await visitCount(siteId)).toBe(result.visits_created);

    const { rows } = await pool.query<{ scheduled_date: string }>(
      `select scheduled_date from public.visits where site_id = $1 order by scheduled_date`,
      [siteId],
    );
    // Every one lands on Sunday, and none before today.
    for (const row of rows) {
      const [year, month, day] = row.scheduled_date.split('-').map(Number) as [
        number,
        number,
        number,
      ];
      expect(new Date(Date.UTC(year, month - 1, day)).getUTCDay()).toBe(0);
      expect(row.scheduled_date >= today()).toBe(true);
    }
  });

  it('creates nothing on a second run, which is what makes the job safe on a timer', async () => {
    await addPattern(planId);

    const first = expectData<GenerationResult>(
      await api.post('/scheduling/generate', { site_id: siteId }, { as: officeStaff.authUserId }),
    );
    const after = await visitCount(siteId);

    const second = expectData<GenerationResult>(
      await api.post('/scheduling/generate', { site_id: siteId }, { as: officeStaff.authUserId }),
    );

    expect(first.visits_created).toBeGreaterThan(0);
    expect(second.visits_created).toBe(0);
    expect(await visitCount(siteId)).toBe(after);
  });

  it('gives a two-visit plan exactly two visits in every month, never three', async () => {
    /*
     * The monthly count is the basis (owner instruction, 2026-09-24). The old
     * fourteen-day cadence put three visits in some months of a two-visit
     * plan (the 1st, 15th and 29th); now each month gets the plan's count, on
     * the 1st and 3rd occurrence of the pattern's weekday.
     */
    await pool.query(`update public.site_plans set visits_per_month = 2 where id = $1`, [planId]);
    await addPattern(planId, {
      frequency: 'biweekly',
      dayOfWeek: 2,
      anchorDate: plusDays(2),
    });

    await api.post('/scheduling/generate', { site_id: siteId }, { as: officeStaff.authUserId });

    const { rows } = await pool.query<{ month: string; visits: number; days: number[] }>(
      `select to_char(scheduled_date, 'YYYY-MM') as month, count(*)::int as visits,
              array_agg(extract(day from scheduled_date)::int order by scheduled_date) as days
         from public.visits where site_id = $1 and status <> 'cancelled'
        group by 1 order by 1`,
      [siteId],
    );

    expect(rows.length).toBeGreaterThanOrEqual(6);
    for (const row of rows) expect(row.visits).toBeLessThanOrEqual(2);
    // Every month the window fully covers has exactly two, a fortnight apart.
    for (const row of rows.slice(1, -1)) {
      expect(row.visits).toBe(2);
      expect(row.days[1]! - row.days[0]!).toBe(14);
    }
  });

  it('leaves a date that already has a visit alone', async () => {
    await addPattern(planId, { frequency: 'weekly', dayOfWeek: 0 });

    // A one-off visit already on the calendar for a day the pattern wants.
    const { rows: sundays } = await pool.query<{ next_sunday: string }>(
      `select (date_trunc('week', $1::date + interval '1 day') + interval '6 days')::date::text
              as next_sunday`,
      [today()],
    );
    const clash = sundays[0]!.next_sunday;
    await createVisit(pool, siteId, planId, { scheduledDate: clash });

    await api.post('/scheduling/generate', { site_id: siteId }, { as: officeStaff.authUserId });

    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.visits
        where site_id = $1 and scheduled_date = $2::date`,
      [siteId, clash],
    );
    expect(Number(rows[0]!.count)).toBe(1);
  });

  it('ignores a pattern that has been switched off', async () => {
    await addPattern(planId, { active: false });

    const result = expectData<GenerationResult>(
      await api.post('/scheduling/generate', { site_id: siteId }, { as: officeStaff.authUserId }),
    );

    expect(result.visits_created).toBe(0);
  });

  it('fills a version that starts later only from its own start date', async () => {
    // Close the current version and open one that starts next year.
    await pool.query(`update public.site_plans set valid_to = $2::date where id = $1`, [
      planId,
      plusDays(120),
    ]);
    const future = await createSitePlan(pool, siteId, ownerAdmin.employeeId, {
      validFrom: plusDays(120),
    });
    await addPattern(future);

    const result = expectData<GenerationResult>(
      await api.post('/scheduling/generate', { site_id: siteId }, { as: officeStaff.authUserId }),
    );

    // The version in force today has no pattern, so it writes nothing. The
    // version agreed to start in 120 days writes its visits from that day on
    // and not a day before — as the plan-change transaction already did when
    // such a version was created (DECISIONS.md §34).
    expect(result.visits_created).toBeGreaterThan(0);
    const { rows } = await pool.query<{ first: string }>(
      `select min(scheduled_date)::text as first from public.visits where site_id = $1`,
      [siteId],
    );
    expect(rows[0]!.first >= plusDays(120)).toBe(true);
  });

  it('covers every site in scope when no site is named', async () => {
    await addPattern(planId);

    const otherCustomer = await createCustomer(pool, 'Deli');
    const otherSite = await createSite(pool, otherCustomer, 'Deli branch');
    const otherPlan = await createSitePlan(pool, otherSite, ownerAdmin.employeeId, {
      validFrom: '2026-01-01',
    });
    await addPattern(otherPlan);

    const result = expectData<GenerationResult>(
      await api.post('/scheduling/generate', {}, { as: ownerAdmin.authUserId }),
    );

    expect(result.sites).toBe(2);
    expect(await visitCount(otherSite)).toBeGreaterThan(0);
  });

  it('refuses a technician and a customer user', async () => {
    for (const actor of [technician.authUserId, accountOwner.authUserId]) {
      const response = await api.post('/scheduling/generate', {}, { as: actor });
      expect(response.status).toBe(403);
      expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
    }
  });

  it('requires an idempotency key, like every other business-critical write', async () => {
    const response = await api.post(
      '/scheduling/generate',
      {},
      { as: ownerAdmin.authUserId, idempotencyKey: null },
    );

    expect(errorCode(response)).toBe('MISSING_IDEMPOTENCY_KEY');
  });
});
