import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  createCustomer,
  createCustomerUser,
  createEmployee,
  createPlanTemplate,
  createSite,
  createSitePlan,
  createVisit,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * Plan versioning and the schedule it produces.
 *
 * The rule underneath everything here is that a plan row is never edited to
 * change price or terms: a change closes the current version and inserts a new
 * one, so a charge issued last month still resolves to the terms in force when
 * it was issued. These cases hold that line from three directions — the API
 * refuses a downgrade or short notice, the database refuses overlapping
 * versions, and the schedule is rewritten forward only.
 */

interface PlanRow {
  id: string;
  plan_type: string;
  visits_per_month: number;
  hours_per_visit: string;
  monthly_price: string;
  min_visits_guaranteed: number | null;
  valid_from: string;
  valid_to: string | null;
}

interface PlanChangeResult {
  plan: PlanRow;
  visits_withdrawn: number;
  visits_created: number;
}

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let siteId: string;
let planId: string;

/** Today in the business timezone, which is what the API works in. */
function today(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
}

function plusDays(days: number): string {
  const [year, month, day] = today().split('-').map(Number) as [number, number, number];
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return shifted.toISOString().slice(0, 10);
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
  const templateId = await createPlanTemplate(pool, { name: 'Standard' });
  planId = await createSitePlan(pool, siteId, ownerAdmin.employeeId, {
    templateId,
    validFrom: '2026-01-01',
    visitsPerMonth: 4,
    monthlyPrice: '2400.00',
  });

  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
});

const UPGRADE = {
  visits_per_month: 8,
  hours_per_visit: '3.00',
  monthly_price: '4200.00',
};

describe('GET /sites/:id/plan', () => {
  it('returns the current version and the history behind it', async () => {
    const data = expectData<{ current: PlanRow; history: PlanRow[] }>(
      await api.get(`/sites/${siteId}/plan`, { as: officeStaff.authUserId }),
    );

    expect(data.current.id).toBe(planId);
    expect(data.current.valid_to).toBeNull();
    expect(data.history).toHaveLength(1);
  });

  it('lets the account owner read their own plan', async () => {
    const response = await api.get(`/sites/${siteId}/plan`, { as: accountOwner.authUserId });
    expect(response.status).toBe(200);
  });

  it('refuses a technician, who has no reason to see commercial terms', async () => {
    const response = await api.get(`/sites/${siteId}/plan`, { as: technician.authUserId });
    expect(response.status).toBe(403);
    expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
  });
});

describe('POST /sites/:id/plan/change', () => {
  it('closes the current version and opens a new one rather than editing in place', async () => {
    const validFrom = plusDays(45);

    const result = expectData<PlanChangeResult>(
      await api.post(
        `/sites/${siteId}/plan/change`,
        { ...UPGRADE, valid_from: validFrom, change_reason: 'שדרוג' },
        { as: officeStaff.authUserId },
      ),
    );

    expect(result.plan.valid_from).toBe(validFrom);
    expect(result.plan.valid_to).toBeNull();

    const data = expectData<{ current: PlanRow; history: PlanRow[] }>(
      await api.get(`/sites/${siteId}/plan`, { as: officeStaff.authUserId }),
    );
    expect(data.history).toHaveLength(2);

    // The old row still exists and still says what it always said, apart from
    // now having an end date.
    const previous = data.history.find((version) => version.id === planId);
    expect(previous?.valid_to).toBe(validFrom);
    expect(previous?.monthly_price).toBe('2400.00');
    expect(previous?.visits_per_month).toBe(4);
  });

  it('refuses a downgrade in service level', async () => {
    const response = await api.post(
      `/sites/${siteId}/plan/change`,
      {
        visits_per_month: 2,
        hours_per_visit: '3.00',
        monthly_price: '1200.00',
        valid_from: plusDays(45),
      },
      { as: officeStaff.authUserId },
    );

    expect(errorCode(response)).toBe('PLAN_DOWNGRADE_NOT_PERMITTED');
  });

  it('allows a discount at the same service level, which is not a downgrade', async () => {
    const response = await api.post(
      `/sites/${siteId}/plan/change`,
      {
        visits_per_month: 4,
        hours_per_visit: '3.00',
        monthly_price: '1900.00',
        valid_from: plusDays(45),
        change_reason: 'הנחה מסחרית',
      },
      { as: officeStaff.authUserId },
    );

    expect(response.status).toBe(201);
  });

  it('refuses a change that gives less than thirty days of notice', async () => {
    const response = await api.post(
      `/sites/${siteId}/plan/change`,
      { ...UPGRADE, valid_from: plusDays(10) },
      { as: officeStaff.authUserId },
    );

    expect(errorCode(response)).toBe('PLAN_NOTICE_PERIOD_NOT_MET');
  });

  it('refuses a start date that would overlap the version in force', async () => {
    const response = await api.post(
      `/sites/${siteId}/plan/change`,
      { ...UPGRADE, valid_from: '2025-12-01' },
      { as: officeStaff.authUserId },
    );

    expect(errorCode(response)).toBe('PLAN_VERSION_OVERLAP');
  });

  it('refuses a technician and a customer outright', async () => {
    for (const actor of [technician.authUserId, accountOwner.authUserId]) {
      const response = await api.post(
        `/sites/${siteId}/plan/change`,
        { ...UPGRADE, valid_from: plusDays(45) },
        { as: actor },
      );
      expect(response.status).toBe(403);
    }
  });

  it('replays a retried request instead of opening a second version', async () => {
    const body = { ...UPGRADE, valid_from: plusDays(45) };
    const key = 'a1b2c3d4-0000-4000-8000-00000000f00d';

    const first = await api.post(`/sites/${siteId}/plan/change`, body, {
      as: officeStaff.authUserId,
      idempotencyKey: key,
    });
    const second = await api.post(`/sites/${siteId}/plan/change`, body, {
      as: officeStaff.authUserId,
      idempotencyKey: key,
    });

    expect(second.status).toBe(first.status);
    expect(expectData<PlanChangeResult>(second).plan.id).toBe(
      expectData<PlanChangeResult>(first).plan.id,
    );

    const data = expectData<{ history: PlanRow[] }>(
      await api.get(`/sites/${siteId}/plan`, { as: officeStaff.authUserId }),
    );
    expect(data.history).toHaveLength(2);
  });
});

describe('POST /sites/:id/plan/freeze', () => {
  it('halves the price and guarantees a floor of visits by default', async () => {
    const result = expectData<PlanChangeResult>(
      await api.post(
        `/sites/${siteId}/plan/freeze`,
        { valid_from: plusDays(15) },
        { as: ownerAdmin.authUserId },
      ),
    );

    expect(result.plan.plan_type).toBe('frozen');
    expect(result.plan.monthly_price).toBe('1200.00');
    expect(result.plan.min_visits_guaranteed).toBe(2);
  });

  it('is exempt from the thirty-day notice, because its lead time is negotiated', async () => {
    const response = await api.post(
      `/sites/${siteId}/plan/freeze`,
      { valid_from: plusDays(3) },
      { as: officeStaff.authUserId },
    );

    expect(response.status).toBe(201);
  });

  it('takes the negotiated terms when they differ from the defaults', async () => {
    const result = expectData<PlanChangeResult>(
      await api.post(
        `/sites/${siteId}/plan/freeze`,
        { valid_from: plusDays(15), monthly_price: '900.00', min_visits_guaranteed: 1 },
        { as: ownerAdmin.authUserId },
      ),
    );

    expect(result.plan.monthly_price).toBe('900.00');
    expect(result.plan.min_visits_guaranteed).toBe(1);
  });

  it('refuses to freeze a plan that is already frozen', async () => {
    await api.post(
      `/sites/${siteId}/plan/freeze`,
      { valid_from: plusDays(15) },
      { as: ownerAdmin.authUserId },
    );

    // The frozen version is not yet in force, so the current version is still
    // the standard one; freeze it again from a later date to reach the case.
    const second = await api.post(
      `/sites/${siteId}/plan/freeze`,
      { valid_from: plusDays(40) },
      { as: ownerAdmin.authUserId },
    );

    expect(errorCode(second)).toBe('CONFLICT');
  });
});

describe('the schedule a plan change rewrites', () => {
  it('withdraws future scheduled visits and leaves the past alone', async () => {
    const past = await createVisit(pool, siteId, planId, {
      scheduledDate: '2026-02-02',
      status: 'completed',
    });
    const future = await createVisit(pool, siteId, planId, { scheduledDate: plusDays(60) });

    await api.post(
      `/sites/${siteId}/plan/change`,
      { ...UPGRADE, valid_from: plusDays(45) },
      { as: officeStaff.authUserId },
    );

    const { rows } = await pool.query<{ id: string; status: string }>(
      `select id, status::text as status from public.visits where id = any($1::uuid[])`,
      [[past, future]],
    );
    const byId = new Map(rows.map((row) => [row.id, row.status]));

    expect(byId.get(past)).toBe('completed');
    expect(byId.get(future)).toBe('cancelled');
  });

  it('does not touch a visit inside the notice period, which is already promised', async () => {
    const soon = await createVisit(pool, siteId, planId, { scheduledDate: plusDays(10) });

    await api.post(
      `/sites/${siteId}/plan/change`,
      { ...UPGRADE, valid_from: plusDays(45) },
      { as: officeStaff.authUserId },
    );

    const { rows } = await pool.query<{ status: string }>(
      `select status::text as status from public.visits where id = $1`,
      [soon],
    );
    expect(rows[0]?.status).toBe('scheduled');
  });

  it('generates the new schedule from the pattern the change carries', async () => {
    const result = expectData<PlanChangeResult>(
      await api.post(
        `/sites/${siteId}/plan/change`,
        {
          ...UPGRADE,
          valid_from: plusDays(45),
          pattern: {
            frequency: 'weekly',
            day_of_week: 1,
            start_time_local: '08:00',
            duration_minutes: 180,
            anchor_date: plusDays(45),
          },
        },
        { as: officeStaff.authUserId },
      ),
    );

    expect(result.visits_created).toBeGreaterThan(0);

    const { rows } = await pool.query<{ scheduled_date: string; scheduled_start_time: string }>(
      `select scheduled_date, scheduled_start_time from public.visits
        where site_plan_id = $1 order by scheduled_date limit 3`,
      [result.plan.id],
    );

    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      // Every generated visit lands on the pattern's weekday. Monday is 1.
      const [year, month, day] = row.scheduled_date.split('-').map(Number) as [
        number,
        number,
        number,
      ];
      expect(new Date(Date.UTC(year, month - 1, day)).getUTCDay()).toBe(1);
      expect(row.scheduled_start_time).toMatch(/^08:00/);
    }
  });
});
