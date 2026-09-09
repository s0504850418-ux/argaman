import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  createCustomer,
  createCustomerUser,
  createEmployee,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * The staff list, which the Admin interface needs before it can offer anyone to
 * assign. PERMISSION_MATRIX.md already grants `employees (R)` to owner_admin,
 * senior_technician and office_staff, so these cases are that row and nothing
 * wider.
 */

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let seniorTechnician: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let customerAuthUserId: string;

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
  ownerAdmin = await createEmployee(pool, 'owner_admin', { fullName: 'Owner' });
  officeStaff = await createEmployee(pool, 'office_staff', { fullName: 'Office' });
  seniorTechnician = await createEmployee(pool, 'senior_technician', { fullName: 'Senior' });
  technician = await createEmployee(pool, 'technician', { fullName: 'Technician' });

  const customerId = await createCustomer(pool, 'Bakery');
  const customerUser = await createCustomerUser(pool, customerId, 'primary_account_owner');
  customerAuthUserId = customerUser.authUserId;
});

describe('GET /employees', () => {
  it('returns the active staff to the roles the matrix allows', async () => {
    for (const actor of [ownerAdmin, officeStaff, seniorTechnician]) {
      const response = await api.get('/employees', { as: actor.authUserId });
      expect(response.status).toBe(200);
      const data = expectData<{ items: { id: string; full_name: string }[] }>(response);
      expect(data.items).toHaveLength(4);
    }
  });

  it('refuses a technician, who has no reason to browse the staff list', async () => {
    const response = await api.get('/employees', { as: technician.authUserId });
    expect(response.status).toBe(403);
    expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
  });

  it('refuses a customer user outright', async () => {
    const response = await api.get('/employees', { as: customerAuthUserId });
    expect(response.status).toBe(403);
  });

  it('refuses an unauthenticated caller', async () => {
    const response = await api.get('/employees', { as: null });
    expect(response.status).toBe(401);
  });

  it('filters by role, which is how the assignment form lists technicians', async () => {
    const response = await api.get('/employees?role=technician', {
      as: officeStaff.authUserId,
    });
    const data = expectData<{ items: { id: string; role: string }[] }>(response);
    expect(data.items).toHaveLength(1);
    expect(data.items[0]!.id).toBe(technician.employeeId);
    expect(data.items[0]!.role).toBe('technician');
  });

  it('omits disabled staff, so nobody can be assigned work after losing access', async () => {
    await createEmployee(pool, 'technician', { fullName: 'Left the company', status: 'disabled' });

    const response = await api.get('/employees?role=technician', {
      as: officeStaff.authUserId,
    });
    const data = expectData<{ items: { full_name: string }[] }>(response);
    expect(data.items.map((item) => item.full_name)).toEqual(['Technician']);
  });

  it('does not expose auth identities in the list', async () => {
    const response = await api.get('/employees', { as: ownerAdmin.authUserId });
    expect(JSON.stringify(response.body)).not.toContain('auth_user_id');
  });
});
