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
  createSitePlan,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * The plan catalog (DECISIONS.md §29, routes/plan-templates.ts).
 *
 * No permission row was added for it. Reading rides on `site_plans` (R) —
 * management and the office, which is what the RLS policy already grants —
 * and writing on `site_plans` (C) narrowed to management. These cases hold
 * both halves: the office can see the list it picks from and cannot change a
 * price in it; nobody outside the office sees it at all.
 */

interface Template {
  id: string;
  name: string;
  visits_per_month: number;
  hours_per_visit: string;
  monthly_price: string;
  sos_hourly_rate: string | null;
  is_active: boolean;
  /** Sites whose plan in force today was made from this package (round 2c). */
  linked_site_count?: number;
}

interface SitePlanVersionRead {
  based_on_template_id: string | null;
  visits_per_month: number;
  hours_per_visit: string;
  monthly_price: string;
  sos_hourly_rate: string | null;
}

interface SitePlanRead {
  current: SitePlanVersionRead | null;
  /** The next version to take effect, when one is scheduled (the version-in-effect rule). */
  upcoming: SitePlanVersionRead | null;
}

const WEEKLY = {
  name: 'שירות שבועי',
  visits_per_month: 4,
  hours_per_visit: '2.00',
  monthly_price: '2400.00',
  sos_hourly_rate: '250.00',
};

let pool: Pool;
let api: TestApi;
let owner: { employeeId: string; authUserId: string };
let office: { employeeId: string; authUserId: string };
let senior: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let siteId: string;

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
  office = await createEmployee(pool, 'office_staff');
  senior = await createEmployee(pool, 'senior_technician');
  technician = await createEmployee(pool, 'technician');
  const customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Bakery branch');
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
});

async function create(body: Record<string, unknown>, as = owner.authUserId) {
  return api.post('/plan-templates', body, { as });
}

async function list(as: string): Promise<Template[]> {
  return expectData<{ items: Template[] }>(await api.get('/plan-templates', { as })).items;
}

describe('the catalog', () => {
  it('is written by management, with the terms kept as decimal strings', async () => {
    const template = expectData<Template>(await create(WEEKLY));

    expect(template).toMatchObject({ ...WEEKLY, is_active: true });
    expect(await list(owner.authUserId)).toHaveLength(1);
  });

  it('is read by the office, which picks from it, and not written by it', async () => {
    expectData<Template>(await create(WEEKLY));

    expect((await list(office.authUserId)).map((template) => template.name)).toEqual([
      'שירות שבועי',
    ]);
    expect(errorCode(await create({ ...WEEKLY, name: 'אחר' }, office.authUserId))).toBe(
      'ROLE_NOT_PERMITTED',
    );
  });

  it('is closed to field staff and to every customer', async () => {
    for (const as of [senior.authUserId, technician.authUserId]) {
      expect(errorCode(await api.get('/plan-templates', { as }))).toBe('ROLE_NOT_PERMITTED');
      expect(errorCode(await create(WEEKLY, as))).toBe('ROLE_NOT_PERMITTED');
    }
    const customer = await api.get('/plan-templates', { as: accountOwner.authUserId });
    expect(customer.status).toBeGreaterThanOrEqual(400);
  });

  it('refuses a second package with the same name', async () => {
    expectData<Template>(await create(WEEKLY));

    expect(errorCode(await create({ ...WEEKLY, name: ' שירות שבועי ' }))).toBe('CONFLICT');
  });

  it('refuses an amount with grouping commas — the screens strip them first', async () => {
    expect(errorCode(await create({ ...WEEKLY, monthly_price: '2,400' }))).toBe(
      'VALIDATION_FAILED',
    );
  });

  it('counts the sites whose plan in force was made from each package (round 2c)', async () => {
    const template = expectData<Template>(await create(WEEKLY));
    expectData<Template>(await create({ ...WEEKLY, name: 'מסלול אחר' }));

    const customerId = await createCustomer(pool, 'Counting customer');
    const linkedSiteId = await createSite(pool, customerId, 'On the package');
    await createSitePlan(pool, linkedSiteId, owner.employeeId, { templateId: template.id });
    // A version that ended is not "on" the package any more...
    const formerSiteId = await createSite(pool, customerId, 'Moved on');
    await createSitePlan(pool, formerSiteId, owner.employeeId, {
      templateId: template.id,
      validFrom: '2026-01-01',
      validTo: '2026-02-01',
    });
    // ...and one that has not started yet is not in force either.
    const upcomingSiteId = await createSite(pool, customerId, 'Starting later');
    await createSitePlan(pool, upcomingSiteId, owner.employeeId, {
      templateId: template.id,
      validFrom: '2030-01-01',
    });
    // A custom plan names no template and counts for nobody.
    await createSitePlan(pool, siteId, owner.employeeId);

    const byName = new Map(
      (await list(owner.authUserId)).map((row) => [row.name, row.linked_site_count]),
    );
    expect(byName.get('שירות שבועי')).toBe(1);
    expect(byName.get('מסלול אחר')).toBe(0);
  });
});

describe('editing a package', () => {
  it('changes the terms, retires it, and writes both values to the audit log', async () => {
    const { id } = expectData<Template>(await create(WEEKLY));

    const edited = expectData<Template>(
      await api.patch(
        `/plan-templates/${id}`,
        { monthly_price: '2500.00', is_active: false },
        { as: owner.authUserId },
      ),
    );

    expect(edited).toMatchObject({ monthly_price: '2500.00', is_active: false });
    // Untouched fields are left as they were, including the emergency rate.
    expect(edited).toMatchObject({ visits_per_month: 4, sos_hourly_rate: '250.00' });

    const { rows } = await pool.query<{ action: string; previous: string; next: string }>(
      `select action, previous_value->>'monthly_price' as previous,
              new_value->>'monthly_price' as next
         from public.audit_log where entity_id = $1 order by occurred_at`,
      [id],
    );
    expect(rows).toEqual([
      { action: 'plan_template.created', previous: null, next: '2400.00' },
      { action: 'plan_template.updated', previous: '2400.00', next: '2500.00' },
    ]);
  });

  it('clears the emergency rate only when asked to', async () => {
    const { id } = expectData<Template>(await create(WEEKLY));

    const cleared = expectData<Template>(
      await api.patch(`/plan-templates/${id}`, { sos_hourly_rate: null }, { as: owner.authUserId }),
    );

    expect(cleared.sos_hourly_rate).toBeNull();
  });

  it('never reaches a site plan already made from it', async () => {
    const { id } = expectData<Template>(await create(WEEKLY));
    const validFrom = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);

    expectData(
      await api.post(
        `/sites/${siteId}/plan/change`,
        {
          based_on_template_id: id,
          visits_per_month: 4,
          hours_per_visit: '2.00',
          monthly_price: '2400.00',
          sos_hourly_rate: '250.00',
          valid_from: validFrom,
        },
        { as: office.authUserId },
      ),
    );

    await api.patch(
      `/plan-templates/${id}`,
      { monthly_price: '9999.00', sos_hourly_rate: '400.00' },
      { as: owner.authUserId },
    );

    const plan = expectData<SitePlanRead>(
      await api.get(`/sites/${siteId}/plan`, { as: owner.authUserId }),
    );
    // The version starts in 40 days, so it is the upcoming one, not the one in
    // effect today (valid_from <= today < valid_to); what matters here is that
    // it kept its own terms when the package changed.
    expect(plan.upcoming).toMatchObject({
      based_on_template_id: id,
      monthly_price: '2400.00',
      sos_hourly_rate: '250.00',
    });
  });

  it('refuses the office, and an unknown package', async () => {
    const { id } = expectData<Template>(await create(WEEKLY));

    expect(
      errorCode(
        await api.patch(
          `/plan-templates/${id}`,
          { monthly_price: '1.00' },
          { as: office.authUserId },
        ),
      ),
    ).toBe('ROLE_NOT_PERMITTED');
    expect(
      errorCode(
        await api.patch(
          '/plan-templates/00000000-0000-4000-8000-00000000abcd',
          { monthly_price: '1.00' },
          { as: owner.authUserId },
        ),
      ),
    ).toBe('NOT_FOUND');
  });
});
