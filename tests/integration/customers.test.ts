import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createTestApi, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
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
 * GET /customers, GET /customers/:id, PATCH /customers/:id — the customer card.
 *
 * The customer is the umbrella above sites (ERD.md), and a card that groups a
 * customer's sites is what the owner asked for on 2026-09-23. Authorization
 * rides on the `sites` rows: reading a customer is reading its sites, editing
 * its name is `sites` (U). A customer user sees their own customer and the
 * sites their access list allows; a technician sees no customer at all,
 * because a customer is not a site somebody was sent to.
 */

interface CustomerShape {
  id: string;
  name: string;
  legal_name: string | null;
  status: string;
  notes: string | null;
  site_count: number;
}

interface CustomerCard extends CustomerShape {
  sites: { id: string; name: string; open_tickets: number; next_visit_date: string | null }[];
}

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let customerA: string;
let siteA1: string;
let siteA2: string;
let customerB: string;
let siteB1: string;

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
  customerA = await createCustomer(pool, 'Alpha Foods');
  siteA1 = await createSite(pool, customerA, 'Alpha North');
  siteA2 = await createSite(pool, customerA, 'Alpha South');
  customerB = await createCustomer(pool, 'Beta Bakery');
  siteB1 = await createSite(pool, customerB, 'Beta Main');
});

describe('GET /customers', () => {
  it('lists every customer with its site count, for staff', async () => {
    const data = expectData<{ items: CustomerShape[] }>(
      await api.get('/customers', { as: officeStaff.authUserId }),
    );
    expect(data.items.map((row) => [row.name, row.site_count])).toEqual([
      ['Alpha Foods', 2],
      ['Beta Bakery', 1],
    ]);
  });

  it('shows a customer user their own customer only', async () => {
    const user = await createCustomerUser(pool, customerB, 'primary_account_owner');
    const data = expectData<{ items: CustomerShape[] }>(
      await api.get('/customers', { as: user.authUserId }),
    );
    expect(data.items.map((row) => row.id)).toEqual([customerB]);
  });

  it('is refused to a technician', async () => {
    const call = await api.get('/customers', { as: technician.authUserId });
    expect(call.status).toBe(403);
  });
});

describe('GET /customers/:id', () => {
  it('groups the sites with an open-ticket count and the next visit', async () => {
    const planId = await createSitePlan(pool, siteA1, ownerAdmin.employeeId);
    const visitId = await createVisit(pool, siteA1, planId, { scheduledDate: '2099-01-05' });
    await createTicket(pool, siteA1, { visitId, createdByEmployeeId: officeStaff.employeeId });
    await createTicket(pool, siteA1, { createdByEmployeeId: officeStaff.employeeId });

    const card = expectData<CustomerCard>(
      await api.get(`/customers/${customerA}`, { as: ownerAdmin.authUserId }),
    );

    expect(card.name).toBe('Alpha Foods');
    expect(card.site_count).toBe(2);
    expect(card.sites.map((site) => site.name)).toEqual(['Alpha North', 'Alpha South']);
    expect(card.sites[0]).toMatchObject({ open_tickets: 2, next_visit_date: '2099-01-05' });
    expect(card.sites[1]).toMatchObject({ open_tickets: 0, next_visit_date: null });
    expect(siteA2).toBe(card.sites[1]!.id);
  });

  it('narrows a site employee to the sites on their access list', async () => {
    const employee = await createCustomerUser(pool, customerA, 'site_employee', {
      siteIds: [siteA2],
    });
    const card = expectData<CustomerCard>(
      await api.get(`/customers/${customerA}`, { as: employee.authUserId }),
    );
    expect(card.sites.map((site) => site.id)).toEqual([siteA2]);
  });

  it('reads another customer as not found, for a customer user', async () => {
    const user = await createCustomerUser(pool, customerB, 'primary_account_owner');
    const call = await api.get(`/customers/${customerA}`, { as: user.authUserId });
    expect(call.status).toBe(404);
    expect(siteB1).toBeTruthy();
  });
});

describe('PATCH /customers/:id', () => {
  it('lets the office correct the name and notes, and records it', async () => {
    const call = await api.patch(
      `/customers/${customerA}`,
      { name: 'Alpha Foods Ltd', notes: 'פותח בשבת' },
      { as: officeStaff.authUserId },
    );
    expect(call.status).toBe(200);
    expect(expectData<CustomerShape>(call)).toMatchObject({
      name: 'Alpha Foods Ltd',
      notes: 'פותח בשבת',
    });

    const audit = await pool.query<{ action: string }>(
      `select action from public.audit_log where entity_id = $1`,
      [customerA],
    );
    expect(audit.rows.map((row) => row.action)).toEqual(['customer.updated']);
  });

  it('is refused to a technician and to customer users', async () => {
    const user = await createCustomerUser(pool, customerA, 'primary_account_owner');
    for (const actor of [technician, user]) {
      const call = await api.patch(
        `/customers/${customerA}`,
        { name: 'Nope' },
        { as: actor.authUserId },
      );
      expect(call.status).toBe(403);
    }
  });
});
