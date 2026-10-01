import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  createCustomer,
  createCustomerUser,
  createEmployee,
  createPlanTemplate,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * A customer set up whole, and a site's regular technician (owner
 * instruction, round 2a items 7 and 9, 2026-09-29).
 *
 * `POST /sites` takes the branch contact, the regular technician ("טכנאי
 * קבוע") and the first plan with its weekly pattern, in one transaction; the
 * plan's visits are generated at once and go to the regular technician.
 * `PATCH /sites/:id` changes the contact and the regular technician, and a
 * change moves only the visits the system had handed out — a visit the
 * office assigned by hand stays where it was.
 *
 * The clock is fixed: Monday 5 October 2026, 11:00 in Jerusalem. The
 * generation window and "future" are both measured from it, never from the
 * machine's own date.
 */

const NOW = new Date('2026-10-05T08:00:00Z');
const LATER = new Date('2026-11-20T08:00:00Z');

interface SiteShape {
  id: string;
  customer_id: string;
  contact_name: string | null;
  contact_phone: string | null;
  default_technician_id?: string | null;
  default_technician_name?: string | null;
  default_technician_active?: boolean;
  plan?: { id: string; visits_per_month: number; based_on_template_id: string | null };
  visits_created?: number;
}

let pool: Pool;
let api: TestApi;
let owner: { employeeId: string; authUserId: string };
let office: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let secondTechnician: { employeeId: string; authUserId: string };
let templateId: string;

function wizardBody(overrides: Record<string, unknown> = {}) {
  return {
    customer_name: 'מאפיית הכיכר',
    name: 'סניף ראשי',
    address: 'רחוב הדגן 3, ירושלים',
    service_area: 'ירושלים',
    contact_name: 'רונית',
    contact_phone: '050-1234567',
    default_technician_id: technician.employeeId,
    plan: {
      based_on_template_id: templateId,
      visits_per_month: 4,
      hours_per_visit: '2',
      monthly_price: '2400.00',
      sos_hourly_rate: '250.00',
      valid_from: '2026-10-05',
      pattern: {
        frequency: 'weekly',
        day_of_week: 0,
        start_time_local: '08:00',
        duration_minutes: 120,
        anchor_date: '2026-10-05',
      },
    },
    ...overrides,
  };
}

async function liveAssignments(siteId: string) {
  const { rows } = await pool.query<{
    visit_id: string;
    employee_id: string;
    assigned_by_employee_id: string | null;
    scheduled_date: string;
  }>(
    `select va.visit_id, va.employee_id, va.assigned_by_employee_id,
            v.scheduled_date::text as scheduled_date
       from public.visit_assignments va
       join public.visits v on v.id = va.visit_id
      where v.site_id = $1 and va.deleted_at is null and v.status = 'scheduled'
      order by v.scheduled_date`,
    [siteId],
  );
  return rows;
}

async function scheduledVisits(siteId: string) {
  const { rows } = await pool.query<{ id: string; scheduled_date: string }>(
    `select id, scheduled_date::text as scheduled_date from public.visits
      where site_id = $1 and status = 'scheduled' and deleted_at is null
      order by scheduled_date`,
    [siteId],
  );
  return rows;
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
  owner = await createEmployee(pool, 'owner_admin');
  office = await createEmployee(pool, 'office_staff');
  technician = await createEmployee(pool, 'technician', { fullName: 'אבי הטכנאי' });
  secondTechnician = await createEmployee(pool, 'senior_technician', { fullName: 'דנה' });
  templateId = await createPlanTemplate(pool, { name: 'שירות שבועי' });
});

describe('POST /sites with the whole set-up', () => {
  it('creates the customer, the site, its contact, its plan and its visits, all given to the regular technician', async () => {
    const call = await api.post('/sites', wizardBody(), { as: owner.authUserId, now: NOW });

    expect(call.status).toBe(201);
    const site = expectData<SiteShape>(call);
    expect(site).toMatchObject({
      contact_name: 'רונית',
      contact_phone: '050-1234567',
      default_technician_id: technician.employeeId,
      default_technician_name: 'אבי הטכנאי',
      default_technician_active: true,
    });
    expect(site.plan).toMatchObject({ visits_per_month: 4, based_on_template_id: templateId });
    expect(site.visits_created).toBeGreaterThan(0);

    const visits = await scheduledVisits(site.id);
    expect(visits.length).toBe(site.visits_created);
    // Every one a Sunday, from the plan's first day on.
    for (const visit of visits) {
      expect(new Date(`${visit.scheduled_date}T12:00:00Z`).getUTCDay()).toBe(0);
      expect(visit.scheduled_date >= '2026-10-05').toBe(true);
    }

    const assignments = await liveAssignments(site.id);
    expect(assignments.length).toBe(visits.length);
    for (const assignment of assignments) {
      expect(assignment.employee_id).toBe(technician.employeeId);
      // Made by the setting, not by a person.
      expect(assignment.assigned_by_employee_id).toBeNull();
    }
  });

  it('lets the office set a customer up the same way (sites (C) and site_plans (C))', async () => {
    const call = await api.post('/sites', wizardBody(), { as: office.authUserId, now: NOW });
    expect(call.status).toBe(201);
  });

  it('refuses a technician', async () => {
    const call = await api.post('/sites', wizardBody(), { as: technician.authUserId, now: NOW });
    expect(call.status).toBe(403);
  });

  it('refuses a regular technician who is not an active technician, and creates nothing', async () => {
    const disabled = await createEmployee(pool, 'technician', { status: 'disabled' });
    for (const candidate of [office.employeeId, disabled.employeeId]) {
      const call = await api.post('/sites', wizardBody({ default_technician_id: candidate }), {
        as: owner.authUserId,
        now: NOW,
      });
      expect(errorCode(call)).toBe('VALIDATION_FAILED');
    }
    const customers = await pool.query(`select 1 from public.customers`);
    expect(customers.rowCount).toBe(0);
  });

  it('requires a pattern with a first plan: a plan without one would roll forward nothing', async () => {
    const body = wizardBody();
    const plan = { ...(body.plan as Record<string, unknown>) };
    delete plan['pattern'];
    const call = await api.post('/sites', { ...body, plan }, { as: owner.authUserId, now: NOW });
    expect(errorCode(call)).toBe('VALIDATION_FAILED');
  });

  it('still creates a bare site when no plan is sent, as an older client may (no screen does)', async () => {
    const call = await api.post(
      '/sites',
      { customer_name: 'לקוח', name: 'סניף', address: 'כתובת 1' },
      { as: owner.authUserId, now: NOW },
    );
    expect(call.status).toBe(201);
    const site = expectData<SiteShape>(call);
    expect(site.plan).toBeUndefined();
    expect(site.contact_name).toBeNull();
  });

  it('refuses a new site under an archived customer', async () => {
    const customerId = await createCustomer(pool, 'בארכיון');
    await pool.query(
      `update public.customers
          set status = 'cancelled', archived_at = now(), archived_reason = 'עזב',
              archived_by_employee_id = $2
        where id = $1`,
      [customerId, owner.employeeId],
    );
    const call = await api.post(
      '/sites',
      { customer_id: customerId, name: 'סניף', address: 'כתובת 1' },
      { as: owner.authUserId, now: NOW },
    );
    expect(errorCode(call)).toBe('CONFLICT');
  });

  it('does not tell a customer user who the regular technician is', async () => {
    const created = expectData<SiteShape>(
      await api.post('/sites', wizardBody(), { as: owner.authUserId, now: NOW }),
    );
    const customerUser = await createCustomerUser(
      pool,
      created.customer_id,
      'primary_account_owner',
    );
    const read = expectData<SiteShape>(
      await api.get(`/sites/${created.id}`, { as: customerUser.authUserId, now: NOW }),
    );
    expect(read.contact_phone).toBe('050-1234567');
    expect(read).not.toHaveProperty('default_technician_id');
    expect(read).not.toHaveProperty('default_technician_name');
  });
});

describe('PATCH /sites/:id — contact and regular technician', () => {
  it('sets, keeps and clears the contact: absent is unchanged, null is none', async () => {
    const site = expectData<SiteShape>(
      await api.post('/sites', wizardBody(), { as: owner.authUserId, now: NOW }),
    );

    const renamed = expectData<SiteShape>(
      await api.patch(
        `/sites/${site.id}`,
        { contact_name: 'משה' },
        { as: office.authUserId, now: NOW },
      ),
    );
    expect(renamed.contact_name).toBe('משה');
    expect(renamed.contact_phone).toBe('050-1234567');

    const cleared = expectData<SiteShape>(
      await api.patch(
        `/sites/${site.id}`,
        { contact_phone: null },
        { as: office.authUserId, now: NOW },
      ),
    );
    expect(cleared.contact_phone).toBeNull();
    expect(cleared.contact_name).toBe('משה');
  });

  it('moves the visits the setting gave out to the new regular technician, and leaves a hand-made one alone', async () => {
    const site = expectData<SiteShape>(
      await api.post('/sites', wizardBody(), { as: owner.authUserId, now: NOW }),
    );
    const visits = await scheduledVisits(site.id);
    const handMade = visits[2]!;
    // The office gives one visit to somebody else by hand.
    const helper = await createEmployee(pool, 'technician', { fullName: 'עוזר' });
    const assigned = await api.post(
      `/visits/${handMade.id}/assign`,
      { assignments: [{ employee_id: helper.employeeId }] },
      { as: office.authUserId, now: NOW },
    );
    expect(assigned.status).toBe(200);

    const changed = await api.patch(
      `/sites/${site.id}`,
      { default_technician_id: secondTechnician.employeeId },
      { as: office.authUserId, now: NOW },
    );
    expect(changed.status).toBe(200);
    expect(expectData<SiteShape>(changed).default_technician_name).toBe('דנה');

    const after = await liveAssignments(site.id);
    expect(after.find((row) => row.visit_id === handMade.id)?.employee_id).toBe(helper.employeeId);
    const others = after.filter((row) => row.visit_id !== handMade.id);
    expect(others.length).toBe(visits.length - 1);
    for (const row of others) expect(row.employee_id).toBe(secondTechnician.employeeId);

    const unassigned = await pool.query(
      `select 1 from public.audit_log where action = 'visit.unassigned'`,
    );
    expect(unassigned.rowCount).toBe(visits.length - 1);
  });

  it('leaves the visits waiting for assignment when the regular technician is cleared', async () => {
    const site = expectData<SiteShape>(
      await api.post('/sites', wizardBody(), { as: owner.authUserId, now: NOW }),
    );
    await api.patch(
      `/sites/${site.id}`,
      { default_technician_id: null },
      { as: owner.authUserId, now: NOW },
    );
    expect(await liveAssignments(site.id)).toEqual([]);
  });

  it('gives the rolled-forward visits to the regular technician too', async () => {
    const site = expectData<SiteShape>(
      await api.post('/sites', wizardBody(), { as: owner.authUserId, now: NOW }),
    );
    const before = (await scheduledVisits(site.id)).length;

    // Six weeks later the daily roll reaches further into the future.
    const rolled = await api.post(
      '/scheduling/generate',
      { site_id: site.id },
      { as: office.authUserId, now: LATER },
    );
    expect(rolled.status).toBeLessThan(300);

    const visits = await scheduledVisits(site.id);
    expect(visits.length).toBeGreaterThan(before);
    const assignments = await liveAssignments(site.id);
    expect(assignments.length).toBe(visits.length);
    for (const row of assignments) expect(row.employee_id).toBe(technician.employeeId);
  });

  it('refuses a regular technician who is not a technician', async () => {
    const site = expectData<SiteShape>(
      await api.post('/sites', wizardBody(), { as: owner.authUserId, now: NOW }),
    );
    const call = await api.patch(
      `/sites/${site.id}`,
      { default_technician_id: office.employeeId },
      { as: owner.authUserId, now: NOW },
    );
    expect(errorCode(call)).toBe('VALIDATION_FAILED');
  });
});

describe('the business owner, and the derived branch name (fix run 2026-10-01, finding 1)', () => {
  const ownerBody = () =>
    wizardBody({
      name: null,
      contact_name: null,
      contact_phone: null,
      owner_contact_name: 'יוסי הבעלים',
      owner_contact_phone: '052-7654321',
    });

  it('stores the owner on a NEW customer and names the first branch after the business', async () => {
    const call = await api.post('/sites', ownerBody(), { as: owner.authUserId, now: NOW });
    expect(call.status).toBe(201);
    const site = expectData<
      SiteShape & {
        name: string;
        owner_contact_name: string | null;
        owner_contact_phone: string | null;
      }
    >(call);
    expect(site.name).toBe('מאפיית הכיכר');
    expect(site.owner_contact_name).toBe('יוסי הבעלים');
    expect(site.owner_contact_phone).toBe('052-7654321');

    const { rows } = await pool.query(
      `select owner_contact_name, owner_contact_phone from public.customers where id = $1`,
      [site.customer_id],
    );
    expect(rows[0]).toEqual({
      owner_contact_name: 'יוסי הבעלים',
      owner_contact_phone: '052-7654321',
    });
  });

  it('refuses a SECOND nameless branch: two branches under one name tell nobody apart', async () => {
    const first = expectData<SiteShape>(
      await api.post('/sites', ownerBody(), { as: owner.authUserId, now: NOW }),
    );
    const second = await api.post(
      '/sites',
      wizardBody({ customer_id: first.customer_id, customer_name: null, name: null, plan: null }),
      { as: owner.authUserId, now: NOW },
    );
    expect(errorCode(second)).toBe('VALIDATION_FAILED');
  });

  it("rides the technician's own day as the fallback contact, offline payload included", async () => {
    const site = expectData<SiteShape & { id: string }>(
      await api.post('/sites', ownerBody(), { as: owner.authUserId, now: NOW }),
    );
    const visits = await scheduledVisits(site.id);
    const firstDate = visits[0]?.scheduled_date;
    expect(firstDate).toBeTruthy();

    const day = expectData<{
      visits: {
        contact_name: string | null;
        owner_contact_name: string | null;
        owner_contact_phone: string | null;
      }[];
    }>(
      await api.get(`/technicians/${technician.employeeId}/day?date=${firstDate ?? ''}`, {
        as: technician.authUserId,
        now: NOW,
      }),
    );
    expect(day.visits.length).toBeGreaterThan(0);
    expect(day.visits[0]).toMatchObject({
      contact_name: null,
      owner_contact_name: 'יוסי הבעלים',
      owner_contact_phone: '052-7654321',
    });
  });

  it('lets the card correct the owner later, at customer level', async () => {
    const site = expectData<SiteShape>(
      await api.post('/sites', ownerBody(), { as: owner.authUserId, now: NOW }),
    );
    const patched = await api.patch(
      `/customers/${site.customer_id}`,
      { owner_contact_name: 'דליה הבעלים', owner_contact_phone: '050-9998877' },
      { as: office.authUserId, now: NOW },
    );
    expect(patched.status).toBe(200);
    const card = expectData<{
      owner_contact_name: string | null;
      owner_contact_phone: string | null;
    }>(await api.get(`/customers/${site.customer_id}`, { as: office.authUserId, now: NOW }));
    expect(card.owner_contact_name).toBe('דליה הבעלים');
    expect(card.owner_contact_phone).toBe('050-9998877');
  });
});
