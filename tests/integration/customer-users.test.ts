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
 * Customer-side users, managed from outside.
 *
 * Two matrix rows meet on one endpoint, and the cases that matter are the ones
 * that show they are not the same row: Argaman disables an account, an account
 * owner decides which branches a colleague sees, and neither does the other's
 * job. Cross-tenant reach is checked in both directions, because the site
 * access list is the mechanism the whole customer-side tenant boundary rests
 * on.
 */

interface CustomerUser {
  id: string;
  customer_id: string;
  customer_name: string;
  role: string;
  full_name: string;
  status: string;
  site_ids: string[];
}

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let senior: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };

let accountOwner: { customerUserId: string; authUserId: string };
let siteEmployee: { customerUserId: string; authUserId: string };
let rivalOwner: { customerUserId: string; authUserId: string };
let rivalEmployee: { customerUserId: string; authUserId: string };

let customerId: string;
let siteId: string;
let secondSiteId: string;
let rivalSiteId: string;

async function list(as: string, query = ''): Promise<CustomerUser[]> {
  return expectData<{ items: CustomerUser[] }>(await api.get(`/customer-users${query}`, { as }))
    .items;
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
  senior = await createEmployee(pool, 'senior_technician');
  technician = await createEmployee(pool, 'technician');

  customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Bakery branch');
  secondSiteId = await createSite(pool, customerId, 'Second branch');

  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
  siteEmployee = await createCustomerUser(pool, customerId, 'site_employee', {
    siteIds: [siteId],
  });

  const rivalCustomerId = await createCustomer(pool, 'Deli');
  rivalSiteId = await createSite(pool, rivalCustomerId, 'Deli branch');
  rivalOwner = await createCustomerUser(pool, rivalCustomerId, 'primary_account_owner');
  rivalEmployee = await createCustomerUser(pool, rivalCustomerId, 'site_employee', {
    siteIds: [rivalSiteId],
  });
});

describe('reading them', () => {
  it('shows the office every customer user and the sites each may reach', async () => {
    const items = await list(officeStaff.authUserId);

    expect(items).toHaveLength(4);
    const employee = items.find((item) => item.id === siteEmployee.customerUserId);
    expect(employee?.site_ids).toEqual([siteId]);
  });

  it('leaves an account owner list empty, because their reach is the customer', async () => {
    const items = await list(ownerAdmin.authUserId, `?customer_id=${customerId}`);

    const owner = items.find((item) => item.id === accountOwner.customerUserId);
    // Empty by design rather than by omission: the row would imply the list is
    // what decides, and it is not.
    expect(owner?.site_ids).toEqual([]);
  });

  it('narrows to one customer and to one site', async () => {
    expect(await list(ownerAdmin.authUserId, `?customer_id=${customerId}`)).toHaveLength(2);
    expect(
      (await list(ownerAdmin.authUserId, `?site_id=${siteId}`)).map((item) => item.id),
    ).toEqual([siteEmployee.customerUserId]);
  });

  it('shows an account owner their own organisation and nobody else', async () => {
    const items = await list(accountOwner.authUserId);

    expect(items.map((item) => item.customer_id)).toEqual([customerId, customerId]);
  });

  it('ignores a customer filter naming somebody else organisation', async () => {
    const rivalCustomer = (await list(rivalOwner.authUserId))[0]!.customer_id;

    const items = await list(accountOwner.authUserId, `?customer_id=${rivalCustomer}`);

    // Their own confinement is applied on top of whatever they asked for.
    expect(items).toEqual([]);
  });

  it('is closed to a site employee, a technician and a senior technician', async () => {
    for (const as of [siteEmployee.authUserId, technician.authUserId, senior.authUserId]) {
      expect(errorCode(await api.get('/customer-users', { as }))).toBe('ROLE_NOT_PERMITTED');
    }
  });
});

describe('what Argaman may change', () => {
  it('disables an account without deleting the person', async () => {
    const response = await api.patch(
      `/customer-users/${siteEmployee.customerUserId}`,
      { status: 'disabled' },
      { as: officeStaff.authUserId },
    );

    expect(expectData<CustomerUser>(response).status).toBe('disabled');

    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.customer_users where id = $1`,
      [siteEmployee.customerUserId],
    );
    expect(Number(rows[0]!.count)).toBe(1);
  });

  it('records the disabling in the audit log, and the re-enabling separately', async () => {
    await api.patch(
      `/customer-users/${siteEmployee.customerUserId}`,
      { status: 'disabled' },
      { as: ownerAdmin.authUserId },
    );
    await api.patch(
      `/customer-users/${siteEmployee.customerUserId}`,
      { status: 'active' },
      { as: ownerAdmin.authUserId },
    );

    const { rows } = await pool.query<{ action: string }>(
      `select action from public.audit_log where entity_id = $1 order by occurred_at`,
      [siteEmployee.customerUserId],
    );
    expect(rows.map((row) => row.action)).toEqual([
      'customer_user.disabled',
      'customer_user.enabled',
    ]);
  });

  it('locks the identity at the provider as well as in the row', async () => {
    api.identity.disables.length = 0;

    await api.patch(
      `/customer-users/${siteEmployee.customerUserId}`,
      { status: 'disabled' },
      { as: officeStaff.authUserId },
    );

    expect(api.identity.disables).toEqual([
      { authUserId: siteEmployee.authUserId, disabled: true },
    ]);
  });

  it('writes nothing when the status is already what was asked for', async () => {
    await api.patch(
      `/customer-users/${siteEmployee.customerUserId}`,
      { status: 'active' },
      { as: ownerAdmin.authUserId },
    );

    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.audit_log where entity_id = $1`,
      [siteEmployee.customerUserId],
    );
    expect(Number(rows[0]!.count)).toBe(0);
  });

  it('is closed to a technician and to a senior technician', async () => {
    for (const as of [technician.authUserId, senior.authUserId]) {
      const response = await api.patch(
        `/customer-users/${siteEmployee.customerUserId}`,
        { status: 'disabled' },
        { as },
      );
      expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
    }
  });
});

describe('what an account owner may change', () => {
  it('sets which branches a colleague may see', async () => {
    const response = await api.patch(
      `/customer-users/${siteEmployee.customerUserId}`,
      { site_ids: [siteId, secondSiteId] },
      { as: accountOwner.authUserId },
    );

    expect(expectData<CustomerUser>(response).site_ids).toHaveLength(2);
  });

  it('takes the list as given, removing what is not on it', async () => {
    await api.patch(
      `/customer-users/${siteEmployee.customerUserId}`,
      { site_ids: [secondSiteId] },
      { as: accountOwner.authUserId },
    );

    // A whole list rather than an add and a remove, so nothing granted can be
    // lost track of.
    expect(
      expectData<CustomerUser>(
        await api.patch(
          `/customer-users/${siteEmployee.customerUserId}`,
          { site_ids: [secondSiteId] },
          { as: accountOwner.authUserId },
        ),
      ).site_ids,
    ).toEqual([secondSiteId]);
  });

  it('revokes every site with an empty list', async () => {
    const response = await api.patch(
      `/customer-users/${siteEmployee.customerUserId}`,
      { site_ids: [] },
      { as: accountOwner.authUserId },
    );

    expect(expectData<CustomerUser>(response).site_ids).toEqual([]);
  });

  it('records the change as a permission change', async () => {
    await api.patch(
      `/customer-users/${siteEmployee.customerUserId}`,
      { site_ids: [secondSiteId] },
      { as: accountOwner.authUserId },
    );

    const { rows } = await pool.query<{ action: string }>(
      `select action from public.audit_log where entity_id = $1`,
      [siteEmployee.customerUserId],
    );
    expect(rows.map((row) => row.action)).toEqual(['customer_user.access_changed']);
  });

  it('cannot disable anybody', async () => {
    const response = await api.patch(
      `/customer-users/${siteEmployee.customerUserId}`,
      { status: 'disabled' },
      { as: accountOwner.authUserId },
    );

    // The customer-side matrix names the site access resource and nothing
    // else. A customer who needs an account disabled telephones the office.
    expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
  });

  it('cannot reach a user of another organisation', async () => {
    const response = await api.patch(
      `/customer-users/${rivalEmployee.customerUserId}`,
      { site_ids: [rivalSiteId] },
      { as: accountOwner.authUserId },
    );

    expect(errorCode(response)).toBe('NOT_FOUND');
  });

  it('cannot grant a site belonging to another customer', async () => {
    const response = await api.patch(
      `/customer-users/${siteEmployee.customerUserId}`,
      { site_ids: [rivalSiteId] },
      { as: accountOwner.authUserId },
    );

    // The database refuses it too; saying so plainly is the difference between
    // a mistake somebody can correct and one that looks broken.
    expect(errorCode(response)).toBe('VALIDATION_FAILED');

    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.customer_user_site_access
        where customer_user_id = $1 and site_id = $2`,
      [siteEmployee.customerUserId, rivalSiteId],
    );
    expect(Number(rows[0]!.count)).toBe(0);
  });

  it('cannot give an account owner a site list', async () => {
    const response = await api.patch(
      `/customer-users/${accountOwner.customerUserId}`,
      { site_ids: [siteId] },
      { as: accountOwner.authUserId },
    );

    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('is closed to a site employee', async () => {
    const response = await api.patch(
      `/customer-users/${siteEmployee.customerUserId}`,
      { site_ids: [siteId] },
      { as: siteEmployee.authUserId },
    );

    expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
  });
});

describe('the shape of a request', () => {
  it('refuses one that changes nothing', async () => {
    const response = await api.patch(
      `/customer-users/${siteEmployee.customerUserId}`,
      {},
      { as: ownerAdmin.authUserId },
    );

    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('refuses a user that does not exist', async () => {
    const response = await api.patch(
      `/customer-users/${randomUUID()}`,
      { status: 'disabled' },
      { as: ownerAdmin.authUserId },
    );

    expect(errorCode(response)).toBe('NOT_FOUND');
  });

  it('refuses an unauthenticated caller', async () => {
    expect((await api.get('/customer-users', { as: null })).status).toBe(401);
  });
});
