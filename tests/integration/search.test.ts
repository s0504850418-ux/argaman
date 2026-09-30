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
  createTicket,
  createVisit,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * Global search.
 *
 * API_CONTRACTS.md §4 gives it one sentence — grouped results by customer,
 * site, ticket and visit — and PERMISSION_MATRIX.md gives it one row:
 * management, the office and a senior technician, never a technician and never
 * a customer. These cases are that sentence and that row.
 */

interface SearchResults {
  query: string;
  customers: { id: string; name: string; site_count: number }[];
  sites: { id: string; name: string; address: string; customer_name: string }[];
  tickets: { id: string; title: string; site_name: string }[];
  visits: { id: string; site_name: string; scheduled_date: string }[];
}

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let senior: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };

let bakeryId: string;
let bakerySiteId: string;
let deliSiteId: string;

async function search(
  term: string,
  as = ownerAdmin.authUserId,
  extra = '',
): Promise<SearchResults> {
  return expectData<SearchResults>(
    await api.get(`/search?q=${encodeURIComponent(term)}${extra}`, { as }),
  );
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

  bakeryId = await createCustomer(pool, 'מאפיית הבוקר');
  bakerySiteId = await createSite(pool, bakeryId, 'סניף רחביה', 'רחוב עזה 12, ירושלים');

  const deliId = await createCustomer(pool, 'מעדניית שמעון');
  deliSiteId = await createSite(pool, deliId, 'סניף תלפיות', 'דרך חברון 90, ירושלים');

  accountOwner = await createCustomerUser(pool, bakeryId, 'primary_account_owner');
});

describe('what it finds', () => {
  it('groups the answer by entity type', async () => {
    const results = await search('מאפיית');

    // Five groups since CRM. Leads sits with the customers and sites because
    // that is the question somebody is usually asking: "have we spoken to
    // these people before" has no answer without it.
    expect(Object.keys(results)).toEqual([
      'query',
      'customers',
      'sites',
      'leads',
      'tickets',
      'visits',
    ]);
    expect(results.customers.map((customer) => customer.name)).toEqual(['מאפיית הבוקר']);
  });

  it('counts a customer sites, so a name on its own is still useful', async () => {
    await createSite(pool, bakeryId, 'סניף קטמון', 'הרצוג 5, ירושלים');

    const results = await search('הבוקר');

    expect(results.customers[0]!.site_count).toBe(2);
  });

  it('finds a customer by its legal name', async () => {
    await pool.query(`update public.customers set legal_name = 'הבוקר בע"מ' where id = $1`, [
      bakeryId,
    ]);

    expect((await search('בע"מ')).customers).toHaveLength(1);
  });

  it('finds a site by its address, which is how anybody would look for one', async () => {
    const results = await search('דרך חברון');

    expect(results.sites.map((site) => site.name)).toEqual(['סניף תלפיות']);
    expect(results.sites[0]!.customer_name).toBe('מעדניית שמעון');
  });

  it('finds a site by its customer name (round 2c: the office searches by the customer)', async () => {
    const results = await search('מעדניית שמעון');

    // Nothing in the site's own name or address matches; the customer does.
    expect(results.sites.map((site) => site.name)).toEqual(['סניף תלפיות']);
  });

  it('finds a site by its customer legal name', async () => {
    await pool.query(`update public.customers set legal_name = 'מאפיות הבוקר בע"מ' where id = $1`, [
      bakeryId,
    ]);

    const results = await search('מאפיות הבוקר בע"מ');

    expect(results.sites.map((site) => site.name)).toEqual(['סניף רחביה']);
  });

  it('finds a ticket by its title and by its description', async () => {
    await createTicket(pool, bakerySiteId, {
      createdByEmployeeId: officeStaff.employeeId,
      title: 'המקרר לא מקרר',
    });
    await pool.query(
      `insert into public.tickets (site_id, title, status, created_by_type, created_by_employee_id, description)
       values ($1, 'תקלה כללית', 'open', 'employee', $2, 'רעש חזק מהמדחס')`,
      [deliSiteId, officeStaff.employeeId],
    );

    expect((await search('מקרר')).tickets.map((ticket) => ticket.title)).toEqual(['המקרר לא מקרר']);
    expect((await search('מדחס')).tickets.map((ticket) => ticket.title)).toEqual(['תקלה כללית']);
  });

  it('names the site a ticket belongs to', async () => {
    await createTicket(pool, bakerySiteId, {
      createdByEmployeeId: officeStaff.employeeId,
      title: 'המקרר לא מקרר',
    });

    expect((await search('מקרר')).tickets[0]!.site_name).toBe('סניף רחביה');
  });

  it('finds a visit through its site', async () => {
    const planId = await createSitePlan(pool, bakerySiteId, ownerAdmin.employeeId);
    await createVisit(pool, bakerySiteId, planId, { scheduledDate: '2026-04-15' });

    const results = await search('רחביה');

    // A visit has no text of its own; where it is and when it is are what a
    // person actually knows about one.
    expect(results.visits).toHaveLength(1);
    expect(results.visits[0]!.scheduled_date).toBe('2026-04-15');
  });

  it('finds a visit by its date', async () => {
    const planId = await createSitePlan(pool, bakerySiteId, ownerAdmin.employeeId);
    await createVisit(pool, bakerySiteId, planId, { scheduledDate: '2026-04-15' });

    expect((await search('2026-04-15')).visits).toHaveLength(1);
  });

  it('ignores case', async () => {
    await createSite(pool, bakeryId, 'Central Branch', 'Jaffa 1, Jerusalem');

    expect((await search('central')).sites).toHaveLength(1);
    expect((await search('CENTRAL')).sites).toHaveLength(1);
  });

  it('returns empty groups rather than an error when nothing matches', async () => {
    const results = await search('אין דבר כזה');

    expect(results).toMatchObject({ customers: [], sites: [], tickets: [], visits: [] });
  });

  it('treats a wildcard character as a character', async () => {
    await createSite(pool, bakeryId, 'סניף 100% טרי', 'אגריפס 3, ירושלים');

    // `like` would have matched every site here. Searching for a per-cent sign
    // should find the site with one in its name.
    expect((await search('100%')).sites).toHaveLength(1);
    // Under `like`, "0%" would match every name beginning with a zero.
    expect((await search('0%')).sites.map((site) => site.name)).toEqual(['סניף 100% טרי']);
  });

  it('leaves deleted records out', async () => {
    await pool.query(`update public.sites set deleted_at = now() where id = $1`, [deliSiteId]);

    expect((await search('תלפיות')).sites).toEqual([]);
  });

  it('caps each group', async () => {
    for (let index = 0; index < 4; index += 1) {
      await createSite(pool, bakeryId, `סניף מספר ${String(index)}`, `רחוב ${String(index)}`);
    }

    const results = await search('סניף מספר', ownerAdmin.authUserId, '&limit=2');

    expect(results.sites).toHaveLength(2);
  });

  it('refuses a term too short to mean anything', async () => {
    const response = await api.get('/search?q=א', { as: ownerAdmin.authUserId });

    // One character matches nearly everything, and the caller cannot tell that
    // from a real result.
    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('refuses a missing term', async () => {
    const response = await api.get('/search', { as: ownerAdmin.authUserId });

    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });
});

describe('who may use it', () => {
  it('serves management, the office and a senior technician', async () => {
    for (const as of [ownerAdmin.authUserId, officeStaff.authUserId, senior.authUserId]) {
      const response = await api.get('/search?q=מאפיית', { as });
      expect(response.status).toBe(200);
    }
  });

  it('is closed to a technician', async () => {
    const response = await api.get('/search?q=מאפיית', { as: technician.authUserId });

    expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
  });

  it('is closed to a customer, including for their own site', async () => {
    const response = await api.get('/search?q=רחביה', { as: accountOwner.authUserId });

    expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
  });

  it('is closed to an unauthenticated caller', async () => {
    const response = await api.get('/search?q=מאפיית', { as: null });

    expect(response.status).toBe(401);
  });
});
