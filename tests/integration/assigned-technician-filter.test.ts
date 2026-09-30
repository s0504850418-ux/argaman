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
  createTicket,
  createVisit,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * The assigned-technician filter (owner instruction, round 2d item 1.2).
 *
 * `GET /visits?technician_id=` and `GET /tickets?technician_id=` answer with
 * only the rows the named employee actually holds a live assignment on,
 * through `visit_assignments` — not the site's regular technician, which is
 * what the boards filtered by before. Staff only: a customer sending the
 * parameter is refused (`ROLE_NOT_PERMITTED`), because who is assigned where
 * is hidden from customers on the single-visit read as well. A technician's
 * own scope still applies on top, so a technician filtering on a colleague
 * sees nothing rather than the colleague's board.
 */

let pool: Pool;
let api: TestApi;
let owner: { employeeId: string; authUserId: string };
let techA: { employeeId: string; authUserId: string };
let techB: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let siteId: string;
let visitOfA: string;
let visitOfB: string;
let unassignedVisit: string;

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
  techA = await createEmployee(pool, 'technician', { fullName: 'אבי' });
  techB = await createEmployee(pool, 'technician', { fullName: 'בני' });
  const customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Branch');
  const planId = await createSitePlan(pool, siteId, owner.employeeId);
  visitOfA = await createVisit(pool, siteId, planId, { scheduledDate: '2026-03-01' });
  visitOfB = await createVisit(pool, siteId, planId, { scheduledDate: '2026-03-02' });
  unassignedVisit = await createVisit(pool, siteId, planId, { scheduledDate: '2026-03-03' });
  await assignVisit(pool, visitOfA, techA.employeeId);
  await assignVisit(pool, visitOfB, techB.employeeId);
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
});

describe('GET /visits?technician_id=', () => {
  it('narrows to the visits the employee is actually assigned to', async () => {
    const data = expectData<{ items: { id: string }[] }>(
      await api.get(`/visits?technician_id=${techA.employeeId}`, { as: owner.authUserId }),
    );

    expect(data.items.map((visit) => visit.id)).toEqual([visitOfA]);
  });

  it('does not count a withdrawn assignment', async () => {
    await pool.query(
      `update public.visit_assignments set deleted_at = now()
        where visit_id = $1 and employee_id = $2`,
      [visitOfA, techA.employeeId],
    );

    const data = expectData<{ items: { id: string }[] }>(
      await api.get(`/visits?technician_id=${techA.employeeId}`, { as: owner.authUserId }),
    );

    expect(data.items).toEqual([]);
  });

  it('keeps the technician inside their own scope: no filter shows only their own visits', async () => {
    const data = expectData<{ items: { id: string }[] }>(
      await api.get('/visits', { as: techA.authUserId }),
    );

    expect(data.items.map((visit) => visit.id)).toEqual([visitOfA]);
  });

  it("gives a technician filtering on a colleague nothing, not the colleague's board", async () => {
    const data = expectData<{ items: { id: string }[] }>(
      await api.get(`/visits?technician_id=${techB.employeeId}`, { as: techA.authUserId }),
    );

    expect(data.items).toEqual([]);
  });

  it('refuses the filter to a customer: assignment is staff information', async () => {
    const response = await api.get(`/visits?technician_id=${techA.employeeId}`, {
      as: accountOwner.authUserId,
    });

    expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
  });

  it('still answers the customer without the filter, exactly as before', async () => {
    const data = expectData<{ items: { id: string }[] }>(
      await api.get('/visits', { as: accountOwner.authUserId }),
    );

    expect(data.items.map((visit) => visit.id)).toEqual([visitOfA, visitOfB, unassignedVisit]);
  });
});

describe('GET /tickets?technician_id=', () => {
  let ticketOnA: string;
  let ticketOnB: string;

  beforeEach(async () => {
    ticketOnA = await createTicket(pool, siteId, {
      visitId: visitOfA,
      status: 'assigned_to_visit',
      createdByEmployeeId: owner.employeeId,
      title: 'על הביקור של אבי',
    });
    ticketOnB = await createTicket(pool, siteId, {
      visitId: visitOfB,
      status: 'assigned_to_visit',
      createdByEmployeeId: owner.employeeId,
      title: 'על הביקור של בני',
    });
    // An open ticket on no visit belongs to nobody's board.
    await createTicket(pool, siteId, {
      status: 'open',
      createdByEmployeeId: owner.employeeId,
      title: 'עדיין לא שויכה',
    });
  });

  it('narrows to the tickets riding a visit the employee is assigned to', async () => {
    const data = expectData<{ items: { id: string }[] }>(
      await api.get(`/tickets?technician_id=${techA.employeeId}`, { as: owner.authUserId }),
    );

    expect(data.items.map((ticket) => ticket.id)).toEqual([ticketOnA]);
  });

  it('leaves the unlinked open ticket out for either technician filter', async () => {
    const data = expectData<{ items: { id: string }[] }>(
      await api.get(`/tickets?technician_id=${techB.employeeId}`, { as: owner.authUserId }),
    );

    expect(data.items.map((ticket) => ticket.id)).toEqual([ticketOnB]);
  });

  it('refuses the filter to a customer', async () => {
    const response = await api.get(`/tickets?technician_id=${techA.employeeId}`, {
      as: accountOwner.authUserId,
    });

    expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
  });
});
