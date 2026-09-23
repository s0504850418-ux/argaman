import { randomUUID } from 'node:crypto';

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
 * POST /sites and PATCH /sites/:id — the customer who never was a lead.
 *
 * Owner decision, 2026-09-23: a customer and a site can be added directly,
 * through the same set-up conversion performs (`customer-service.ts`). The
 * permission rows are the matrix's existing `sites` (C) and `sites` (U):
 * management and the office may, and nobody else — not a technician, not a
 * customer user of any role. The matrix itself is untouched.
 */

interface SiteShape {
  id: string;
  customer_id: string;
  customer_name: string;
  name: string;
  address: string;
  service_area: string | null;
  status: string;
  created_customer?: boolean;
}

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let seniorTechnician: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let customerId: string;
let existingSite: string;
let accountOwner: { customerUserId: string; authUserId: string };

const NEW_SITE = {
  customer_name: 'מאפיית הכיכר',
  legal_name: 'הכיכר בע״מ',
  name: 'סניף ראשי',
  address: 'רחוב הדגן 3, ירושלים',
  service_area: 'ירושלים',
};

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
  customerId = await createCustomer(pool, 'Existing Customer');
  existingSite = await createSite(pool, customerId, 'Existing Site');
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
});

describe('POST /sites', () => {
  it('lets management create a customer and its first site in one step', async () => {
    const call = await api.post('/sites', NEW_SITE, { as: ownerAdmin.authUserId });

    expect(call.status).toBe(201);
    const site = expectData<SiteShape>(call);
    expect(site).toMatchObject({
      customer_name: NEW_SITE.customer_name,
      name: NEW_SITE.name,
      address: NEW_SITE.address,
      service_area: 'ירושלים',
      status: 'active',
      created_customer: true,
    });

    const customers = await pool.query<{ name: string; legal_name: string | null }>(
      `select name, legal_name from public.customers where id = $1`,
      [site.customer_id],
    );
    expect(customers.rows[0]).toEqual({
      name: NEW_SITE.customer_name,
      legal_name: NEW_SITE.legal_name,
    });

    // The same two audit entries conversion writes.
    const audit = await pool.query<{ action: string }>(
      `select action from public.audit_log where entity_id in ($1, $2) order by action`,
      [site.customer_id, site.id],
    );
    expect(audit.rows.map((row) => row.action)).toEqual(['customer.created', 'site.created']);
  });

  it('lets the office add a site to an existing customer', async () => {
    const call = await api.post(
      '/sites',
      { customer_id: customerId, name: 'Second Site', address: 'Somewhere 2' },
      { as: officeStaff.authUserId },
    );

    expect(call.status).toBe(201);
    const site = expectData<SiteShape>(call);
    expect(site.customer_id).toBe(customerId);
    expect(site.customer_name).toBe('Existing Customer');
    expect(site.created_customer).toBe(false);

    const listed = expectData<{ items: SiteShape[] }>(
      await api.get(`/sites?customer_id=${customerId}`, { as: officeStaff.authUserId }),
    );
    expect(listed.items.map((row) => row.name).sort()).toEqual(['Existing Site', 'Second Site']);
  });

  it('refuses a body that names neither a customer nor a customer name', async () => {
    const call = await api.post(
      '/sites',
      { name: 'Orphan', address: 'Nowhere' },
      { as: ownerAdmin.authUserId },
    );
    expect(call.status).toBe(422);
    expect(errorCode(call)).toBe('VALIDATION_FAILED');
  });

  it('refuses a customer that does not exist', async () => {
    const call = await api.post(
      '/sites',
      { customer_id: '00000000-0000-4000-8000-000000000000', name: 'X', address: 'Y' },
      { as: ownerAdmin.authUserId },
    );
    expect(call.status).toBe(422);
    expect(errorCode(call)).toBe('VALIDATION_FAILED');
  });

  it('is refused to technicians and to every customer role', async () => {
    for (const actor of [technician, seniorTechnician, accountOwner]) {
      const call = await api.post('/sites', NEW_SITE, { as: actor.authUserId });
      expect(call.status).toBe(403);
      expect(errorCode(call)).toBe('ROLE_NOT_PERMITTED');
    }

    const count = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.sites where deleted_at is null`,
    );
    expect(Number(count.rows[0]!.count)).toBe(1);
  });

  it('answers a retried request with what the first one made', async () => {
    // The key is a UUID, as every client sends (API_CONTRACTS.md section 5).
    const key = randomUUID();
    const first = await api.post('/sites', NEW_SITE, {
      as: ownerAdmin.authUserId,
      idempotencyKey: key,
    });
    const second = await api.post('/sites', NEW_SITE, {
      as: ownerAdmin.authUserId,
      idempotencyKey: key,
    });

    expect(second.status).toBe(first.status);
    expect(expectData<SiteShape>(second).id).toBe(expectData<SiteShape>(first).id);

    const count = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.customers where name = $1`,
      [NEW_SITE.customer_name],
    );
    expect(Number(count.rows[0]!.count)).toBe(1);
  });
});

describe('PATCH /sites/:id', () => {
  it('lets the office correct the name, address and service area', async () => {
    const call = await api.patch(
      `/sites/${existingSite}`,
      { address: 'Corrected 7', service_area: 'North' },
      { as: officeStaff.authUserId },
    );

    expect(call.status).toBe(200);
    expect(expectData<SiteShape>(call)).toMatchObject({
      name: 'Existing Site',
      address: 'Corrected 7',
      service_area: 'North',
    });

    const audit = await pool.query<{ action: string; previous_value: { address: string } }>(
      `select action, previous_value from public.audit_log where entity_id = $1 and action = 'site.updated'`,
      [existingSite],
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]!.previous_value.address).not.toBe('Corrected 7');
  });

  it('refuses an empty update', async () => {
    const call = await api.patch(`/sites/${existingSite}`, {}, { as: ownerAdmin.authUserId });
    expect(call.status).toBe(422);
  });

  it('is refused to technicians and to customer users', async () => {
    for (const actor of [technician, seniorTechnician, accountOwner]) {
      const call = await api.patch(
        `/sites/${existingSite}`,
        { name: 'Renamed' },
        { as: actor.authUserId },
      );
      expect(call.status).toBe(403);
    }
  });

  it('reads as not found for a site that does not exist', async () => {
    const call = await api.patch(
      '/sites/00000000-0000-4000-8000-000000000000',
      { name: 'Ghost' },
      { as: ownerAdmin.authUserId },
    );
    expect(call.status).toBe(404);
  });
});
