import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createPool } from '../helpers/database.ts';
import { createTestApi, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import {
  assignVisit,
  createCustomer,
  createEmployee,
  createPlanTemplate,
  createSite,
  createSitePlan,
  createVisit,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * The branch's contact person on the technician's day (owner instruction,
 * round 2a item 7, 2026-09-29).
 *
 * `GET /technicians/:id/day` carries each visit's `contact_name` and
 * `contact_phone`, read from the site, so the day card can offer "התקשר" on
 * the way; a site without them answers null, which the card shows as "אין
 * טלפון איש קשר". The contact rides the same read the phone caches, so it is
 * there with no signal too. A fixed date, never the real clock: the route
 * reads whatever day it is asked for.
 */

const DAY = '2026-10-05';

let pool: Pool;
let api: TestApi;

interface DayShape {
  date: string;
  visits: {
    id: string;
    site_id: string;
    contact_name: string | null;
    contact_phone: string | null;
  }[];
}

let officeStaff: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let withContact: { siteId: string; visitId: string };
let withoutContact: { siteId: string; visitId: string };
let colleaguesVisitId: string;

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);

  const ownerAdmin = await createEmployee(pool, 'owner_admin', { fullName: 'Owner' });
  officeStaff = await createEmployee(pool, 'office_staff', { fullName: 'Office' });
  technician = await createEmployee(pool, 'technician', { fullName: 'Technician' });
  const colleague = await createEmployee(pool, 'technician', { fullName: 'Colleague' });

  const customerId = await createCustomer(pool, 'Bakery');
  const templateId = await createPlanTemplate(pool, { name: 'Standard' });

  const siteA = await createSite(pool, customerId, 'Bakery north');
  await pool.query(
    `update public.sites set contact_name = 'דני כהן', contact_phone = '052-555-1234'
      where id = $1`,
    [siteA],
  );
  const planA = await createSitePlan(pool, siteA, ownerAdmin.employeeId, { templateId });
  const visitA = await createVisit(pool, siteA, planA, { scheduledDate: DAY });
  await assignVisit(pool, visitA, technician.employeeId);

  const siteB = await createSite(pool, customerId, 'Bakery south');
  const planB = await createSitePlan(pool, siteB, ownerAdmin.employeeId, { templateId });
  const visitB = await createVisit(pool, siteB, planB, { scheduledDate: DAY });
  await assignVisit(pool, visitB, technician.employeeId);

  // The same branch, the same day, somebody else's visit: not on this day.
  colleaguesVisitId = await createVisit(pool, siteA, planA, { scheduledDate: DAY });
  await assignVisit(pool, colleaguesVisitId, colleague.employeeId);

  withContact = { siteId: siteA, visitId: visitA };
  withoutContact = { siteId: siteB, visitId: visitB };
});

async function readDay(asAuthUserId: string): Promise<DayShape> {
  const response = await api.get(`/technicians/${technician.employeeId}/day?date=${DAY}`, {
    as: asAuthUserId,
  });
  expect(response.status).toBe(200);
  return expectData<DayShape>(response);
}

describe('the contact person on the technician day', () => {
  it("carries the site's contact name and telephone on each visit", async () => {
    const day = await readDay(technician.authUserId);

    const visit = day.visits.find((item) => item.id === withContact.visitId);
    expect(visit).toMatchObject({
      site_id: withContact.siteId,
      contact_name: 'דני כהן',
      contact_phone: '052-555-1234',
    });
  });

  it('answers null for a site with no contact person, not an absent field', async () => {
    const day = await readDay(technician.authUserId);

    const visit = day.visits.find((item) => item.id === withoutContact.visitId);
    expect(visit).toBeDefined();
    expect(visit!.contact_name).toBeNull();
    expect(visit!.contact_phone).toBeNull();
  });

  it("still holds only the technician's own visits", async () => {
    const day = await readDay(technician.authUserId);

    expect(day.visits.map((item) => item.id).sort()).toEqual(
      [withContact.visitId, withoutContact.visitId].sort(),
    );
    expect(day.visits.map((item) => item.id)).not.toContain(colleaguesVisitId);
  });

  it('shows what the office writes on the site card, on the next read of the day', async () => {
    const patched = await api.patch(
      `/sites/${withoutContact.siteId}`,
      { contact_name: 'רונית לוי', contact_phone: '03-555-6789' },
      { as: officeStaff.authUserId },
    );
    expect(patched.status).toBe(200);

    const day = await readDay(technician.authUserId);
    const visit = day.visits.find((item) => item.id === withoutContact.visitId);
    expect(visit).toMatchObject({ contact_name: 'רונית לוי', contact_phone: '03-555-6789' });
  });

  it('gives the office the same fields when it reads a technician day', async () => {
    const day = await readDay(officeStaff.authUserId);

    const visit = day.visits.find((item) => item.id === withContact.visitId);
    expect(visit).toMatchObject({ contact_name: 'דני כהן', contact_phone: '052-555-1234' });
  });
});
