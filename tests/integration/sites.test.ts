import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { ApiCall, TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  assignVisit,
  createCustomer,
  createCustomerUser,
  createEmployee,
  createPlanTemplate,
  createSite,
  createSitePlan,
  createVisit,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * GET /sites and GET /sites/:id.
 *
 * One endpoint, three audiences, and the scoping rule lives entirely on the
 * server: staff read the tenant, a technician reads where they have been sent,
 * a customer user reads their access list. The cases below are the matrix rows
 * `sites (R)` from both halves of the document, including the cross-tenant
 * negatives PERMISSION_MATRIX.md's enforcement notes call for explicitly.
 */

interface SiteSummary {
  id: string;
  customer_id: string;
  customer_name: string;
  name: string;
  address: string;
  status: string;
}

function nextCursor(call: ApiCall): string | null {
  return (call.body as { meta: { next_cursor: string | null } }).meta.next_cursor;
}

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let seniorTechnician: { employeeId: string; authUserId: string };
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
  seniorTechnician = await createEmployee(pool, 'senior_technician');
  technician = await createEmployee(pool, 'technician');

  customerA = await createCustomer(pool, 'Customer A');
  siteA1 = await createSite(pool, customerA, 'Alpha');
  siteA2 = await createSite(pool, customerA, 'Beta');

  customerB = await createCustomer(pool, 'Customer B');
  siteB1 = await createSite(pool, customerB, 'Gamma');
});

async function assignTechnicianTo(siteId: string): Promise<void> {
  const planId = await createSitePlan(pool, siteId, ownerAdmin.employeeId);
  const visitId = await createVisit(pool, siteId, planId);
  await assignVisit(pool, visitId, technician.employeeId);
}

describe('GET /sites — staff', () => {
  it('gives management and the office every site in the tenant', async () => {
    for (const actor of [ownerAdmin, officeStaff, seniorTechnician]) {
      const data = expectData<{ items: SiteSummary[] }>(
        await api.get('/sites', { as: actor.authUserId }),
      );
      expect(data.items.map((site) => site.id).sort()).toEqual([siteA1, siteA2, siteB1].sort());
    }
  });

  it('gives a technician only the sites they have been assigned to', async () => {
    await assignTechnicianTo(siteA2);

    const data = expectData<{ items: SiteSummary[] }>(
      await api.get('/sites', { as: technician.authUserId }),
    );

    expect(data.items.map((site) => site.id)).toEqual([siteA2]);
  });

  it('gives a technician with no assignments nothing rather than everything', async () => {
    const data = expectData<{ items: SiteSummary[] }>(
      await api.get('/sites', { as: technician.authUserId }),
    );
    expect(data.items).toEqual([]);
  });

  it('carries the customer name, which is what the office actually searches by', async () => {
    const data = expectData<{ items: SiteSummary[] }>(
      await api.get(`/sites?customer_id=${customerB}`, { as: officeStaff.authUserId }),
    );
    expect(data.items).toHaveLength(1);
    expect(data.items[0]!.customer_name).toBe('Customer B');
  });
});

describe('GET /sites — the plan-template filter (round 2c)', () => {
  interface FilteredSite extends SiteSummary {
    plan_matches_template?: boolean | null;
  }

  let templateId: string;

  beforeEach(async () => {
    templateId = await createPlanTemplate(pool, { name: 'מסלול הבדיקה' });
    // Alpha is on the package, terms untouched. The factory's template and
    // plan agree on visits, hours and price; the SOS rate is nulled to match
    // the template's, which the factory never sets.
    await createSitePlan(pool, siteA1, ownerAdmin.employeeId, {
      templateId,
      sosHourlyRate: null,
    });
    // Beta was made from the package but its price was negotiated away.
    await createSitePlan(pool, siteA2, ownerAdmin.employeeId, {
      templateId,
      monthlyPrice: '9999.00',
      sosHourlyRate: null,
    });
    // Gamma's plan names no template: a custom plan.
    await createSitePlan(pool, siteB1, ownerAdmin.employeeId);
  });

  it('filters to the sites whose plan in force links to the template, and says which still match its terms', async () => {
    const data = expectData<{ items: FilteredSite[] }>(
      await api.get(`/sites?plan_template_id=${templateId}`, { as: officeStaff.authUserId }),
    );

    expect(data.items.map((site) => site.id).sort()).toEqual([siteA1, siteA2].sort());
    const byId = new Map(data.items.map((site) => [site.id, site.plan_matches_template]));
    expect(byId.get(siteA1)).toBe(true);
    // Display-only: the terms drifted from the package, so the screen can say
    // "מותאם אישית" beside the package name.
    expect(byId.get(siteA2)).toBe(false);
  });

  it("filters to custom plans with the literal 'custom', where there is nothing to compare", async () => {
    const data = expectData<{ items: FilteredSite[] }>(
      await api.get('/sites?plan_template_id=custom', { as: officeStaff.authUserId }),
    );

    expect(data.items.map((site) => site.id)).toEqual([siteB1]);
    expect(data.items[0]!.plan_matches_template).toBeNull();
  });

  it('emits no comparison field when the filter was not asked for', async () => {
    const data = expectData<{ items: FilteredSite[] }>(
      await api.get('/sites', { as: officeStaff.authUserId }),
    );

    for (const site of data.items) {
      expect('plan_matches_template' in site).toBe(false);
    }
  });

  it('refuses the filter to a customer: which plan a site is on is site_plans territory', async () => {
    const accountOwner = await createCustomerUser(pool, customerA, 'primary_account_owner');

    const response = await api.get(`/sites?plan_template_id=${templateId}`, {
      as: accountOwner.authUserId,
    });

    expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
  });
});

describe('GET /sites — customer users', () => {
  it('gives a site employee only their access list', async () => {
    const user = await createCustomerUser(pool, customerA, 'site_employee', {
      siteIds: [siteA1],
    });

    const data = expectData<{ items: SiteSummary[] }>(
      await api.get('/sites', { as: user.authUserId }),
    );

    expect(data.items.map((site) => site.id)).toEqual([siteA1]);
  });

  it('gives an account owner every site of their own customer and none of another', async () => {
    const owner = await createCustomerUser(pool, customerA, 'primary_account_owner');

    const data = expectData<{ items: SiteSummary[] }>(
      await api.get('/sites', { as: owner.authUserId }),
    );

    expect(data.items.map((site) => site.id).sort()).toEqual([siteA1, siteA2].sort());
    expect(data.items.map((site) => site.id)).not.toContain(siteB1);
  });

  it('does not let a customer_id filter widen the caller scope', async () => {
    const owner = await createCustomerUser(pool, customerA, 'primary_account_owner');

    // Asking for another customer is not an error; the filter intersects with
    // what the caller may already see, which here is nothing.
    const data = expectData<{ items: SiteSummary[] }>(
      await api.get(`/sites?customer_id=${customerB}`, { as: owner.authUserId }),
    );

    expect(data.items).toEqual([]);
  });
});

describe('GET /sites — pagination', () => {
  it('walks the pages without repeating or skipping a site', async () => {
    const firstCall = await api.get('/sites?limit=2', { as: ownerAdmin.authUserId });
    const first = expectData<{ items: SiteSummary[] }>(firstCall);
    expect(first.items).toHaveLength(2);

    const cursor = nextCursor(firstCall);
    expect(cursor).not.toBeNull();

    const secondCall = await api.get(`/sites?limit=2&cursor=${encodeURIComponent(cursor!)}`, {
      as: ownerAdmin.authUserId,
    });
    const second = expectData<{ items: SiteSummary[] }>(secondCall);

    const seen = [...first.items, ...second.items].map((site) => site.id);
    expect(new Set(seen).size).toBe(3);
    expect([...seen].sort()).toEqual([siteA1, siteA2, siteB1].sort());
    // The last page is short, so there is nothing further to ask for.
    expect(nextCursor(secondCall)).toBeNull();
  });

  it('sorts alphabetically, because the list is something a person reads', async () => {
    const data = expectData<{ items: SiteSummary[] }>(
      await api.get('/sites', { as: ownerAdmin.authUserId }),
    );
    expect(data.items.map((site) => site.name)).toEqual(['Alpha', 'Beta', 'Gamma']);
  });

  it('pages through Hebrew names, sites and customers alike', async () => {
    // Found on Staging on 2026-09-27: a page that ended on a Hebrew name failed
    // with a 500, because the cursor was base64 of the raw name.
    const hebrew = await createCustomer(pool, 'מסעדת הגפן');
    await createSite(pool, hebrew, 'מסעדת הגפן - סניף ירושלים');
    await createSite(pool, hebrew, 'מסעדת הגפן - סניף חיפה');
    await createCustomer(pool, 'מאפיית השדה');

    for (const path of ['/sites', '/customers']) {
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const query: string = cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`;
        const call = await api.get(`${path}?limit=2${query}`, { as: ownerAdmin.authUserId });
        expect({ path, status: call.status }).toEqual({ path, status: 200 });
        seen.push(...expectData<{ items: { id: string }[] }>(call).items.map((row) => row.id));
        cursor = nextCursor(call);
        pages += 1;
      } while (cursor !== null && pages < 10);
      expect({ path, repeats: seen.length - new Set(seen).size }).toEqual({ path, repeats: 0 });
      expect({ path, count: seen.length }).toEqual({ path, count: path === '/sites' ? 5 : 4 });
    }
  });

  it('treats a corrupt cursor as the first page rather than an error', async () => {
    const response = await api.get('/sites?cursor=not-a-real-cursor', {
      as: ownerAdmin.authUserId,
    });
    expect(response.status).toBe(200);
    expect(expectData<{ items: SiteSummary[] }>(response).items).toHaveLength(3);
  });
});

describe('GET /sites/:id', () => {
  it('returns a site to the office', async () => {
    const site = expectData<SiteSummary>(
      await api.get(`/sites/${siteA1}`, { as: officeStaff.authUserId }),
    );
    expect(site.name).toBe('Alpha');
    expect(site.customer_name).toBe('Customer A');
  });

  it('refuses a technician a site they were never sent to', async () => {
    await assignTechnicianTo(siteA1);

    const response = await api.get(`/sites/${siteA2}`, { as: technician.authUserId });

    expect(response.status).toBe(403);
    expect(errorCode(response)).toBe('FORBIDDEN');
  });

  it('allows a technician a site they were sent to', async () => {
    await assignTechnicianTo(siteA1);

    const response = await api.get(`/sites/${siteA1}`, { as: technician.authUserId });

    expect(response.status).toBe(200);
  });

  it('refuses a customer user a site belonging to another customer', async () => {
    const owner = await createCustomerUser(pool, customerA, 'primary_account_owner');

    const response = await api.get(`/sites/${siteB1}`, { as: owner.authUserId });

    expect(response.status).toBe(403);
    expect(errorCode(response)).toBe('CROSS_TENANT_ACCESS_DENIED');
    // The wording deliberately matches a plain not-found: confirming that the
    // site exists under another customer is itself a disclosure.
    expect((response.body as { error: { message: string } }).error.message).toBe(
      'הפריט המבוקש לא נמצא.',
    );
  });

  it('returns not found for a site that does not exist', async () => {
    const response = await api.get('/sites/00000000-0000-4000-8000-000000000000', {
      as: ownerAdmin.authUserId,
    });
    expect(response.status).toBe(404);
  });
});
