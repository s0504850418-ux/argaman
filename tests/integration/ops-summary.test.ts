import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  assignVisit,
  createCustomer,
  createCustomerUser,
  createEmployee,
  createSite,
  createSitePlan,
  createSosRequest,
  createVisit,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * The operations dashboard (owner instruction, round 2d item 1.6).
 *
 * `GET /ops-summary` is the top of the home screen for the owner and the
 * office: counts with no money in them. The definitions under test are the
 * ones the owner asked to be fixed from the data model: a visit is "done"
 * from the technician's arrival (`actual_start_at`, the check-in that moves
 * it to `in_progress`), and "technicians in the field" is arrived-and-not-
 * finished — today's `in_progress` visits by live assignment, plus the
 * handler of an open emergency with an arrival and no departure.
 */

interface OpsSummaryBody {
  as_of: string;
  today: string;
  month: { from: string; to: string };
  technicians_in_field: number;
  customers: { active: number };
  visits: {
    today: { planned: number; done: number };
    month: { planned: number; done: number };
  };
}

let pool: Pool;
let api: TestApi;

let owner: { employeeId: string; authUserId: string };
let office: { employeeId: string; authUserId: string };
let senior: { employeeId: string; authUserId: string };
let techA: { employeeId: string; authUserId: string };
let techB: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let siteId: string;
let planId: string;

// Every request pins the server clock (the harness's `now` override): the
// month bounds and "today" must not follow the real calendar, or this file
// would fail near a real month end for no reason of its own.
const NOW = new Date('2026-09-10T08:00:00Z');
const TODAY = '2026-09-10';

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
});

afterAll(async () => {
  await truncateAll(pool);
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
  owner = await createEmployee(pool, 'owner_admin');
  office = await createEmployee(pool, 'office_staff');
  senior = await createEmployee(pool, 'senior_technician');
  techA = await createEmployee(pool, 'technician', { fullName: 'אבי' });
  techB = await createEmployee(pool, 'technician', { fullName: 'בני' });
  const customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Branch');
  planId = await createSitePlan(pool, siteId, owner.employeeId);
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
});

async function read(as: string): Promise<OpsSummaryBody> {
  return expectData<OpsSummaryBody>(await api.get('/ops-summary', { as, now: NOW }));
}

describe('GET /ops-summary', () => {
  it('opens for the owner and the office, and refuses everyone else', async () => {
    expect((await api.get('/ops-summary', { as: owner.authUserId, now: NOW })).status).toBe(200);
    expect((await api.get('/ops-summary', { as: office.authUserId, now: NOW })).status).toBe(200);

    for (const as of [senior.authUserId, techA.authUserId, accountOwner.authUserId]) {
      expect(errorCode(await api.get('/ops-summary', { as, now: NOW }))).toBe('ROLE_NOT_PERMITTED');
    }
    expect((await api.get('/ops-summary', { as: null, now: NOW })).status).toBe(401);
  });

  it('counts a visit as done from the arrival, and leaves the cancelled out of planned', async () => {
    // Four visits today: not yet arrived, arrived and working, finished,
    // cancelled. Planned = 3 (the cancelled one is out); done = 2 (arrival
    // happened: in progress or completed).
    await createVisit(pool, siteId, planId, { scheduledDate: TODAY });
    const working = await createVisit(pool, siteId, planId, {
      scheduledDate: TODAY,
      status: 'in_progress',
    });
    const finished = await createVisit(pool, siteId, planId, {
      scheduledDate: TODAY,
      status: 'completed',
    });
    // A cancelled visit carries its reason (visits_cancelled_has_reason), so
    // it is cancelled after birth, the way the application does it.
    const cancelled = await createVisit(pool, siteId, planId, { scheduledDate: TODAY });
    await pool.query(
      `update public.visits
          set status = 'cancelled', cancelled_reason = 'בוטל בבדיקה', cancelled_at = now()
        where id = $1`,
      [cancelled],
    );
    await pool.query(
      `update public.visits
          set actual_start_at = '2026-09-10T07:00:00Z',
              actual_end_at = case when id = $2 then '2026-09-10T09:00:00Z'::timestamptz end
        where id in ($1, $2)`,
      [working, finished],
    );

    const summary = await read(office.authUserId);

    expect(summary.today).toBe(TODAY);
    expect(summary.visits.today).toEqual({ planned: 3, done: 2 });
    // The month window holds today's visits too.
    expect(summary.visits.month.planned).toBeGreaterThanOrEqual(3);
    expect(summary.customers.active).toBe(1);
  });

  it('bounds the month by the business calendar', async () => {
    // Inside September, on another day; and outside it, in October.
    await createVisit(pool, siteId, planId, { scheduledDate: '2026-09-25' });
    await createVisit(pool, siteId, planId, { scheduledDate: '2026-10-01' });

    const summary = await read(owner.authUserId);

    expect(summary.month).toEqual({ from: '2026-09-01', to: '2026-09-30' });
    expect(summary.visits.month.planned).toBe(1);
    expect(summary.visits.today).toEqual({ planned: 0, done: 0 });
  });

  it("counts technicians in the field once each: today's live visits, and an SOS handler on site", async () => {
    // Technician A holds two of today's in-progress visits — counted once.
    const first = await createVisit(pool, siteId, planId, {
      scheduledDate: TODAY,
      status: 'in_progress',
    });
    const second = await createVisit(pool, siteId, planId, {
      scheduledDate: TODAY,
      status: 'in_progress',
    });
    await assignVisit(pool, first, techA.employeeId);
    await assignVisit(pool, second, techA.employeeId);
    // A scheduled (not started) visit counts nobody.
    const later = await createVisit(pool, siteId, planId, { scheduledDate: TODAY });
    await assignVisit(pool, later, techB.employeeId);

    // Technician B arrived at an open emergency and has not departed — in the
    // field through the SOS path ("a visit is an arrival, for any reason").
    const sosId = await createSosRequest(pool, siteId, techB.employeeId, {
      createdByEmployeeId: office.employeeId,
    });
    await pool.query(
      `update public.sos_requests
          set status = 'claimed', claimed_by_employee_id = $2, claimed_at = now(),
              technician_arrived_at = '2026-09-10T06:30:00Z'
        where id = $1`,
      [sosId, techB.employeeId],
    );

    const summary = await read(owner.authUserId);

    expect(summary.technicians_in_field).toBe(2);
  });
});
