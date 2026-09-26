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
 * Service areas: a list, and one spelling per area.
 *
 * Owner instruction, part E (2026-09-27): "אזור שירות" becomes a list of the
 * areas already in use, not free text, "אחרת יהיו לי 'ירושלים', 'י-ם'
 * ו'ירושלים ' כשלושה אזורים". The list is `GET /service-areas`; the spelling
 * is settled on every write (packages/server-core/src/service-areas.ts). The
 * pure rules are in service-areas.test.ts; this file proves every write goes
 * through them and that the list is scoped the way `GET /sites` is.
 *
 * The fixture site factory writes the area "Jerusalem".
 */

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let seniorTechnician: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let customerId: string;
let fixtureSite: string;

interface AreaList {
  items: { name: string }[];
}

async function areasFor(as: string): Promise<string[]> {
  return expectData<AreaList>(await api.get('/service-areas', { as })).items.map((a) => a.name);
}

async function storedSiteArea(siteId: string): Promise<string | null> {
  const { rows } = await pool.query<{ service_area: string | null }>(
    `select service_area from public.sites where id = $1`,
    [siteId],
  );
  return rows[0]!.service_area;
}

async function storedLeadArea(leadId: string): Promise<string | null> {
  const { rows } = await pool.query<{ service_area: string | null }>(
    `select service_area from public.leads where id = $1`,
    [leadId],
  );
  return rows[0]!.service_area;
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
  customerId = await createCustomer(pool, 'Existing Customer');
  fixtureSite = await createSite(pool, customerId, 'Existing Site');
});

describe('every write of a service area', () => {
  it('stores a new site in the spelling already in use', async () => {
    const created = expectData<{ id: string; service_area: string | null }>(
      await api.post(
        '/sites',
        {
          customer_id: customerId,
          name: 'Second',
          address: 'Somewhere 2',
          service_area: ' jerusalem ',
        },
        { as: officeStaff.authUserId },
      ),
    );

    expect(created.service_area).toBe('Jerusalem');
    expect(await storedSiteArea(created.id)).toBe('Jerusalem');
  });

  it('tidies a new area rather than refusing it', async () => {
    const created = expectData<{ id: string; service_area: string | null }>(
      await api.post(
        '/sites',
        {
          customer_id: customerId,
          name: 'Third',
          address: 'Somewhere 3',
          service_area: ' באר   שבע ',
        },
        { as: officeStaff.authUserId },
      ),
    );

    expect(created.service_area).toBe('באר שבע');
  });

  it('settles an edited site the same way, and leaves an untouched area alone', async () => {
    await pool.query(`update public.sites set service_area = 'ירושלים' where id = $1`, [
      fixtureSite,
    ]);
    const other = await createSite(pool, customerId, 'Other Site');

    const edited = await api.patch(
      `/sites/${other}`,
      { service_area: 'ירושלים  ' },
      { as: officeStaff.authUserId },
    );
    expect(edited.status).toBe(200);
    expect(await storedSiteArea(other)).toBe('ירושלים');

    const renamed = await api.patch(
      `/sites/${other}`,
      { name: 'Renamed' },
      { as: officeStaff.authUserId },
    );
    expect(renamed.status).toBe(200);
    expect(await storedSiteArea(other)).toBe('ירושלים');
  });

  it('settles a lead when it is opened and when it is edited', async () => {
    const lead = expectData<{ id: string }>(
      await api.post(
        '/leads',
        { business_name: 'מאפיית הבוקר', service_area: 'JERUSALEM' },
        { as: officeStaff.authUserId },
      ),
    );
    expect(await storedLeadArea(lead.id)).toBe('Jerusalem');

    const edited = await api.patch(
      `/leads/${lead.id}`,
      {
        business_name: 'מאפיית הבוקר',
        service_area: '  Jerusalem',
        source: 'other',
      },
      { as: officeStaff.authUserId },
    );
    expect(edited.status).toBe(200);
    expect(await storedLeadArea(lead.id)).toBe('Jerusalem');

    // The same area in other spacing is not a change worth a timeline entry.
    const changes = await pool.query(
      `select 1 from public.lead_activities
        where lead_id = $1 and activity_type = 'details_changed'`,
      [lead.id],
    );
    expect(changes.rowCount).toBe(0);
  });
});

describe('GET /service-areas', () => {
  it('answers each area once, from sites and leads, for the office', async () => {
    // Two sites spell it "Jerusalem" (the fixture's and this one), one does not.
    await createSite(pool, customerId, 'Second Site');
    const untidy = await createSite(pool, customerId, 'Untidy Site');
    await pool.query(`update public.sites set service_area = ' jerusalem ' where id = $1`, [
      untidy,
    ]);
    await api.post(
      '/leads',
      { business_name: 'ליד בצפון', service_area: 'חיפה' },
      { as: officeStaff.authUserId },
    );

    // Hebrew alphabetical order puts Hebrew before Latin.
    expect(await areasFor(officeStaff.authUserId)).toEqual(['חיפה', 'Jerusalem']);
    expect(await areasFor(ownerAdmin.authUserId)).toEqual(['חיפה', 'Jerusalem']);
  });

  it('leaves out the areas only leads carry for a role that may not read leads', async () => {
    await api.post(
      '/leads',
      { business_name: 'ליד בצפון', service_area: 'חיפה' },
      { as: officeStaff.authUserId },
    );

    expect(await areasFor(seniorTechnician.authUserId)).toEqual(['Jerusalem']);
  });

  it("gives a customer user the areas of their own sites and no one else's", async () => {
    const otherCustomer = await createCustomer(pool, 'Other Customer');
    const otherSite = await createSite(pool, otherCustomer, 'Elsewhere');
    await pool.query(`update public.sites set service_area = 'אילת' where id = $1`, [otherSite]);
    const accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');

    expect(await areasFor(accountOwner.authUserId)).toEqual(['Jerusalem']);
  });

  it('refuses a technician, whose read of sites is their own visits', async () => {
    const call = await api.get('/service-areas', { as: technician.authUserId });
    expect(call.status).toBe(403);
    expect(errorCode(call)).toBe('FORBIDDEN');
  });
});
