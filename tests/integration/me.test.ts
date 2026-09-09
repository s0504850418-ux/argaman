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
  truncateAll,
} from '../helpers/factories.ts';

/**
 * GET /me — the identity the middleware resolved.
 *
 * The apps cannot work without it: a Supabase token identifies an auth user
 * and says nothing about whether that user is staff or a customer. What
 * matters here is that it never says more than the caller is entitled to —
 * the site list it returns is the caller's own tenant scope, not a directory.
 */

interface CurrentActor {
  actor_type: string;
  id: string;
  full_name: string;
  role: string;
  customer_id: string | null;
  customer_name: string | null;
  all_sites: boolean;
  site_ids: string[];
}

let pool: Pool;
let api: TestApi;

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
});

describe('GET /me', () => {
  it('returns an employee with their role, which is what gates every screen', async () => {
    const technician = await createEmployee(pool, 'technician', { fullName: 'טכנאי ראשי' });

    const response = await api.get('/me', { as: technician.authUserId });

    expect(response.status).toBe(200);
    const actor = expectData<CurrentActor>(response);
    expect(actor).toMatchObject({
      actor_type: 'employee',
      id: technician.employeeId,
      full_name: 'טכנאי ראשי',
      role: 'technician',
      customer_id: null,
      // Staff are one tenant; a technician is narrowed per record by
      // ownership, not by tenant scope.
      all_sites: true,
    });
  });

  it('returns a customer user with their organisation and their own site list', async () => {
    const customerId = await createCustomer(pool, 'מאפיית הבוקר');
    const siteA = await createSite(pool, customerId, 'סניף א');
    await createSite(pool, customerId, 'סניף ב');

    const siteEmployee = await createCustomerUser(pool, customerId, 'site_employee', {
      siteIds: [siteA],
      fullName: 'עובד סניף',
    });

    const actor = expectData<CurrentActor>(await api.get('/me', { as: siteEmployee.authUserId }));

    expect(actor).toMatchObject({
      actor_type: 'customer_user',
      id: siteEmployee.customerUserId,
      role: 'site_employee',
      customer_id: customerId,
      customer_name: 'מאפיית הבוקר',
      all_sites: false,
    });
    // Their access list, not their employer's whole estate.
    expect(actor.site_ids).toEqual([siteA]);
  });

  it('gives a primary account owner every site under their customer', async () => {
    const customerId = await createCustomer(pool, 'רשת');
    const siteA = await createSite(pool, customerId, 'סניף א');
    const siteB = await createSite(pool, customerId, 'סניף ב');
    const owner = await createCustomerUser(pool, customerId, 'primary_account_owner');

    const actor = expectData<CurrentActor>(await api.get('/me', { as: owner.authUserId }));

    expect([...actor.site_ids].sort()).toEqual([siteA, siteB].sort());
  });

  it('does not leak another customer into the site list', async () => {
    const mine = await createCustomer(pool, 'שלי');
    const mySite = await createSite(pool, mine, 'שלי');
    const theirs = await createCustomer(pool, 'שלהם');
    const theirSite = await createSite(pool, theirs, 'שלהם');
    const owner = await createCustomerUser(pool, mine, 'primary_account_owner');

    const actor = expectData<CurrentActor>(await api.get('/me', { as: owner.authUserId }));

    expect(actor.site_ids).toEqual([mySite]);
    expect(actor.site_ids).not.toContain(theirSite);
  });

  it('refuses an unauthenticated caller', async () => {
    const response = await api.get('/me', { as: null });
    expect(response.status).toBe(401);
    expect(errorCode(response)).toBe('UNAUTHENTICATED');
  });

  it('refuses a disabled employee, so a revoked account cannot even read its own name', async () => {
    const gone = await createEmployee(pool, 'technician', { status: 'disabled' });

    const response = await api.get('/me', { as: gone.authUserId });

    expect(response.status).toBe(403);
    expect(errorCode(response)).toBe('ACCOUNT_DISABLED');
  });

  it('never returns the auth identity', async () => {
    const admin = await createEmployee(pool, 'owner_admin');
    const response = await api.get('/me', { as: admin.authUserId });
    expect(JSON.stringify(response.body)).not.toContain(admin.authUserId);
  });
});
