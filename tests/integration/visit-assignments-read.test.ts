import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createTestApi, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  assignVisit,
  createCustomer,
  createCustomerUser,
  createEmployee,
  createSite,
  createSitePlan,
  createVisit,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * Who is on the visit, on the visit read (round 2b item 10, additive).
 *
 * `GET /visits/:id` answers a staff caller with `assignments` — name and
 * phone included, because the owner's screens dial the technician from it and
 * offer "שיבוץ טכנאי" only when it is empty. A customer's read carries no
 * employee identity at all, exactly as before the field existed.
 */

let pool: Pool;
let api: TestApi;
let owner: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let visitId: string;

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
  technician = await createEmployee(pool, 'technician', { fullName: 'דוד' });
  await pool.query(`update public.employees set phone = '050-1234567' where id = $1`, [
    technician.employeeId,
  ]);
  const customerId = await createCustomer(pool, 'Bakery');
  const siteId = await createSite(pool, customerId, 'Branch');
  const planId = await createSitePlan(pool, siteId, owner.employeeId);
  const future = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
  visitId = await createVisit(pool, siteId, planId, { scheduledDate: future });
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
});

describe('the assignments on a visit read', () => {
  it('answers staff with an empty array while nobody is assigned', async () => {
    const visit = expectData<{ assignments?: unknown }>(
      await api.get(`/visits/${visitId}`, { as: owner.authUserId }),
    );
    expect(visit.assignments).toEqual([]);
  });

  it('answers staff with the assigned technicians, name and phone included', async () => {
    await assignVisit(pool, visitId, technician.employeeId);

    const visit = expectData<{ assignments?: unknown }>(
      await api.get(`/visits/${visitId}`, { as: owner.authUserId }),
    );
    expect(visit.assignments).toEqual([
      {
        employee_id: technician.employeeId,
        full_name: 'דוד',
        phone: '050-1234567',
        role_on_visit: 'primary',
      },
    ]);
  });

  it('leaves a withdrawn assignment out', async () => {
    await assignVisit(pool, visitId, technician.employeeId);
    await pool.query(`update public.visit_assignments set deleted_at = now() where visit_id = $1`, [
      visitId,
    ]);

    const visit = expectData<{ assignments?: unknown }>(
      await api.get(`/visits/${visitId}`, { as: owner.authUserId }),
    );
    expect(visit.assignments).toEqual([]);
  });

  it('gives a customer no employee identity, as before', async () => {
    await assignVisit(pool, visitId, technician.employeeId);

    const visit = expectData<Record<string, unknown>>(
      await api.get(`/visits/${visitId}`, { as: accountOwner.authUserId }),
    );
    expect(visit).not.toHaveProperty('assignments');
    expect(JSON.stringify(visit)).not.toContain(technician.employeeId);
    expect(JSON.stringify(visit)).not.toContain('דוד');
  });
});
