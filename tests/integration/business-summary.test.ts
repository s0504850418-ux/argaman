import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { businessDate } from '@argaman/business-rules';

import { createTestApi, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  createCustomer,
  createCustomerUser,
  createEmployee,
  createSite,
  createSitePlan,
  createSosRequest,
  createTicket,
  createVisit,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * GET /business-summary — the counts on the owner's home screen.
 *
 * Every figure is `count(*)` over a status the state machines define, so
 * what is asserted is that each count reads the right rows and no others: an
 * active site and not a frozen one, today's visit and not tomorrow's, a
 * ticket still open and not one done, an emergency not yet resolved with the
 * one that has waited longest named. And that the door is the owner's alone.
 */

interface Summary {
  as_of: string;
  customers: { active: number };
  sites: { active: number };
  visits_today: { scheduled: number; in_progress: number; completed: number; cancelled: number };
  tickets_open: { open: number; assigned_to_visit: number; in_progress: number };
  sos_open: {
    count: number;
    oldest: { id: string; site_name: string; status: string; requested_at: string } | null;
  };
}

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let seniorTechnician: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let customerId: string;
let siteA: string;
let siteB: string;

const today = (): string => businessDate(new Date());

async function summary(): Promise<Summary> {
  return expectData<Summary>(await api.get('/business-summary', { as: ownerAdmin.authUserId }));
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
  seniorTechnician = await createEmployee(pool, 'senior_technician');
  technician = await createEmployee(pool, 'technician');
  customerId = await createCustomer(pool, 'Alpha Foods');
  siteA = await createSite(pool, customerId, 'Alpha North');
  siteB = await createSite(pool, customerId, 'Alpha South');
});

describe('who may see it', () => {
  it('is the owner alone: the same matrix row as the financial dashboard', async () => {
    const accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
    for (const actor of [officeStaff, seniorTechnician, technician, accountOwner]) {
      const call = await api.get('/business-summary', { as: actor.authUserId });
      expect(call.status).toBe(403);
    }
    const owner = await api.get('/business-summary', { as: ownerAdmin.authUserId });
    expect(owner.status).toBe(200);
  });
});

describe('the business', () => {
  it('counts active customers and sites, and leaves frozen, cancelled and deleted ones out', async () => {
    const other = await createCustomer(pool, 'Beta Bakery');
    const frozen = await createSite(pool, other, 'Beta Frozen');
    await pool.query(`update public.sites set status = 'frozen' where id = $1`, [frozen]);
    const cancelled = await createSite(pool, other, 'Beta Cancelled');
    await pool.query(`update public.sites set status = 'cancelled' where id = $1`, [cancelled]);
    const gone = await createCustomer(pool, 'Gone Ltd');
    await pool.query(`update public.customers set deleted_at = now() where id = $1`, [gone]);

    const data = await summary();

    expect(data.as_of).toBe(today());
    expect(data.customers.active).toBe(2);
    expect(data.sites.active).toBe(2);
  });
});

describe('today', () => {
  it("counts today's visits by status and not tomorrow's", async () => {
    const planId = await createSitePlan(pool, siteA, ownerAdmin.employeeId);
    const now = today();
    await createVisit(pool, siteA, planId, { scheduledDate: now });
    await createVisit(pool, siteA, planId, { scheduledDate: now, status: 'in_progress' });
    await createVisit(pool, siteB, planId, { scheduledDate: now, status: 'completed' });
    // A cancelled visit records when it was cancelled; the schema insists.
    const cancelled = await createVisit(pool, siteB, planId, { scheduledDate: now });
    await pool.query(
      `update public.visits set status = 'cancelled', cancelled_at = now(), cancelled_reason = 'בדיקה'
        where id = $1`,
      [cancelled],
    );
    await createVisit(pool, siteB, planId, { scheduledDate: '2099-01-05' });

    const data = await summary();

    expect(data.visits_today).toEqual({
      scheduled: 1,
      in_progress: 1,
      completed: 1,
      cancelled: 1,
    });
  });

  it('counts the tickets still open by status, and none that are finished', async () => {
    // Past `open`, a ticket belongs to a visit; the schema insists.
    const planId = await createSitePlan(pool, siteA, ownerAdmin.employeeId);
    const visitId = await createVisit(pool, siteA, planId, { scheduledDate: today() });
    const by = { createdByEmployeeId: officeStaff.employeeId };
    await createTicket(pool, siteA, { ...by, status: 'open' });
    await createTicket(pool, siteA, { ...by, status: 'open' });
    await createTicket(pool, siteA, { ...by, visitId, status: 'assigned_to_visit' });
    await createTicket(pool, siteB, { ...by, visitId, status: 'in_progress' });
    await createTicket(pool, siteB, { ...by, visitId, status: 'done' });
    // Reached the way the state machine allows: from in_progress, with a reason.
    const incomplete = await createTicket(pool, siteB, { ...by, visitId, status: 'in_progress' });
    await pool.query(
      `update public.tickets set status = 'incomplete', incomplete_reason = 'בדיקה' where id = $1`,
      [incomplete],
    );
    const cancelled = await createTicket(pool, siteB, { ...by, status: 'open' });
    await pool.query(
      `update public.tickets set status = 'cancelled', cancelled_at = now() where id = $1`,
      [cancelled],
    );

    const data = await summary();

    expect(data.tickets_open).toEqual({ open: 2, assigned_to_visit: 1, in_progress: 1 });
  });

  it('counts the emergencies not yet resolved and names the one waiting longest', async () => {
    const newer = await createSosRequest(pool, siteA, technician.employeeId);
    const older = await createSosRequest(pool, siteB, technician.employeeId);
    await pool.query(
      `update public.sos_requests set requested_at = now() - interval '40 minutes' where id = $1`,
      [older],
    );
    // Claimed is still open; resolved is not.
    await pool.query(
      `update public.sos_requests
          set status = 'claimed', claimed_by_employee_id = $2, claimed_at = now() where id = $1`,
      [newer, technician.employeeId],
    );
    const resolved = await createSosRequest(pool, siteA, technician.employeeId);
    await pool.query(
      `update public.sos_requests
          set status = 'resolved', claimed_by_employee_id = $2, claimed_at = now(), resolved_at = now()
        where id = $1`,
      [resolved, technician.employeeId],
    );

    const data = await summary();

    expect(data.sos_open.count).toBe(2);
    expect(data.sos_open.oldest).toMatchObject({
      id: older,
      site_name: 'Alpha South',
      status: 'open',
    });
  });

  it('reports zero and no call rather than nothing when the day is quiet', async () => {
    const data = await summary();

    expect(data.visits_today).toEqual({ scheduled: 0, in_progress: 0, completed: 0, cancelled: 0 });
    expect(data.tickets_open).toEqual({ open: 0, assigned_to_visit: 0, in_progress: 0 });
    expect(data.sos_open).toEqual({
      count: 0,
      oldest: null,
      long_open_hours: 6,
      long_open: [],
      awaiting_billing_decision: 0,
    });
  });
});
