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
 * The demonstration-data flag and the "הצג נתוני הדגמה" switch
 * (DECISIONS.md section 42, owner decision 0.7): the flag marks and filters,
 * never deletes, and each viewer's switch decides what they see.
 */

let pool: Pool;
let api: TestApi;
let owner: { employeeId: string; authUserId: string };
let office: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let realSite: string;
let demoSite: string;
let demoCustomer: string;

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
  const realCustomer = await createCustomer(pool, 'לקוח אמיתי');
  realSite = await createSite(pool, realCustomer, 'סניף אמיתי');
  await createSitePlan(pool, realSite, owner.employeeId);
  accountOwner = await createCustomerUser(pool, realCustomer, 'primary_account_owner');

  demoCustomer = await createCustomer(pool, 'לקוח הדגמה');
  demoSite = await createSite(pool, demoCustomer, 'סניף הדגמה');
  const demoPlan = await createSitePlan(pool, demoSite, owner.employeeId);
  await pool.query(`update public.customers set is_demo = true where id = $1`, [demoCustomer]);
  await pool.query(`update public.sites set is_demo = true where id = $1`, [demoSite]);
  await pool.query(`update public.site_plans set is_demo = true where id = $1`, [demoPlan]);
  await pool.query(
    `insert into public.charges (site_id, charge_type, source_id, amount, vat_amount, plan_snapshot, description, is_demo,
        billing_period_start, billing_period_end)
     values ($1, 'plan_monthly', $2, 1000.00, 180.00, '{}'::jsonb, 'חיוב הדגמה', true,
             '2026-09-01', '2026-09-30')`,
    [demoSite, demoPlan],
  );
});

const sites = async (as: string) =>
  expectData<{ items: { id: string }[] }>(await api.get('/sites', { as })).items.map(
    (row) => row.id,
  );

describe('the "show demo data" switch', () => {
  it('is on by default: demonstration rows are listed with the rest', async () => {
    expect(await sites(owner.authUserId)).toEqual(expect.arrayContaining([realSite, demoSite]));
    const me = expectData<{ show_demo_data: boolean }>(
      await api.get('/me', { as: owner.authUserId }),
    );
    expect(me.show_demo_data).toBe(true);
  });

  it('filters every list and summary for the viewer who turns it off, and deletes nothing', async () => {
    const before = expectData<{ sites: { active: number }; customers: { active: number } }>(
      await api.get('/business-summary', { as: owner.authUserId }),
    );
    const financeBefore = expectData<{ open_balance?: unknown }>(
      await api.get('/financial-dashboard', { as: owner.authUserId }),
    );

    expectData(
      await api.patch('/me/preferences', { show_demo_data: false }, { as: owner.authUserId }),
    );
    expect(
      expectData<{ show_demo_data: boolean }>(await api.get('/me', { as: owner.authUserId }))
        .show_demo_data,
    ).toBe(false);

    expect(await sites(owner.authUserId)).toEqual([realSite]);
    const customers = expectData<{ items: { id: string }[] }>(
      await api.get('/customers', { as: owner.authUserId }),
    ).items.map((row) => row.id);
    expect(customers).not.toContain(demoCustomer);

    const after = expectData<{ sites: { active: number }; customers: { active: number } }>(
      await api.get('/business-summary', { as: owner.authUserId }),
    );
    expect(after.sites.active).toBe(before.sites.active - 1);
    expect(after.customers.active).toBe(before.customers.active - 1);

    const financeAfter = expectData<Record<string, unknown>>(
      await api.get('/financial-dashboard', { as: owner.authUserId }),
    );
    expect(JSON.stringify(financeAfter)).not.toContain(demoSite);
    expect(JSON.stringify(financeBefore)).toContain(demoSite);

    // Another viewer's switch is their own.
    expect(await sites(office.authUserId)).toEqual(expect.arrayContaining([realSite, demoSite]));

    // Nothing was deleted: the flag filters, it does not remove.
    const { rows } = await pool.query<{ n: number }>(
      `select count(*)::int as n from public.sites where is_demo`,
    );
    expect(rows[0]!.n).toBe(1);
  });

  it('marks what is made on a demonstration site as demonstration data, and nothing else', async () => {
    const onDemo = expectData<{ id: string }>(
      await api.post(
        '/tickets',
        { site_id: demoSite, title: 'תקלה באתר הדגמה' },
        { as: owner.authUserId },
      ),
    );
    const onReal = expectData<{ id: string }>(
      await api.post(
        '/tickets',
        { site_id: realSite, title: 'תקלה אמיתית' },
        { as: owner.authUserId },
      ),
    );
    const { rows } = await pool.query<{ id: string; is_demo: boolean; history_demo: boolean[] }>(
      `select t.id, t.is_demo,
              array(select h.is_demo from public.ticket_status_history h where h.ticket_id = t.id) as history_demo
         from public.tickets t where t.id = any($1::uuid[])`,
      [[onDemo.id, onReal.id]],
    );
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get(onDemo.id)!.is_demo).toBe(true);
    expect(byId.get(onDemo.id)!.history_demo.every(Boolean)).toBe(true);
    expect(byId.get(onReal.id)!.is_demo).toBe(false);
    expect(byId.get(onReal.id)!.history_demo.some(Boolean)).toBe(false);

    // Hidden from the viewer who turned the switch off, like the rest.
    expectData(
      await api.patch('/me/preferences', { show_demo_data: false }, { as: owner.authUserId }),
    );
    const listed = expectData<{ items: { id: string }[] }>(
      await api.get('/tickets', { as: owner.authUserId }),
    ).items.map((row) => row.id);
    expect(listed).toContain(onReal.id);
    expect(listed).not.toContain(onDemo.id);
  });

  it('belongs to Argaman staff: a customer has no such setting', async () => {
    const refused = await api.patch(
      '/me/preferences',
      { show_demo_data: false },
      { as: accountOwner.authUserId },
    );
    expect(refused.status).toBe(403);
  });
});

/**
 * Round 2b item 10ז: the Staging E2E suites mark what they create, so the
 * existing switch hides it. An explicit `is_demo: true` rides ticket creation
 * on both paths — the office opening on behalf of a customer, and a customer
 * in the portal — and the role smoke's sweep marks a ticket after the fact.
 */
describe('tickets the E2E suites create are marked as demonstration data', () => {
  const isDemoOf = async (ticketId: string) => {
    const { rows } = await pool.query<{ is_demo: boolean; history_demo: boolean[] }>(
      `select t.is_demo,
              array(select h.is_demo from public.ticket_status_history h where h.ticket_id = t.id) as history_demo
         from public.tickets t where t.id = $1`,
      [ticketId],
    );
    return rows[0]!;
  };

  it('stores an explicit is_demo: true from the staff route and from the portal route; the default stays false', async () => {
    const byStaff = expectData<{ id: string }>(
      await api.post(
        '/tickets',
        { site_id: realSite, title: 'בדיקה אוטומטית 1', is_demo: true },
        { as: office.authUserId },
      ),
    );
    // The portal create is the same endpoint reached as a customer actor —
    // the portal form posts to POST /tickets like every other client.
    const byCustomer = expectData<{ id: string }>(
      await api.post(
        '/tickets',
        { site_id: realSite, title: 'בדיקה אוטומטית 2', is_demo: true },
        { as: accountOwner.authUserId },
      ),
    );
    const plain = expectData<{ id: string }>(
      await api.post(
        '/tickets',
        { site_id: realSite, title: 'קריאה רגילה' },
        { as: office.authUserId },
      ),
    );

    const staffMade = await isDemoOf(byStaff.id);
    expect(staffMade.is_demo).toBe(true);
    // The history inherits from the ticket, exactly as on a demonstration site.
    expect(staffMade.history_demo.length).toBeGreaterThan(0);
    expect(staffMade.history_demo.every(Boolean)).toBe(true);

    const customerMade = await isDemoOf(byCustomer.id);
    expect(customerMade.is_demo).toBe(true);
    expect(customerMade.history_demo.every(Boolean)).toBe(true);

    expect((await isDemoOf(plain.id)).is_demo).toBe(false);
  });

  it('hides an explicitly marked ticket from the list and the open-tickets counter behind the switch', async () => {
    const flagged = expectData<{ id: string }>(
      await api.post(
        '/tickets',
        { site_id: realSite, title: 'בדיקה אוטומטית 3', is_demo: true },
        { as: accountOwner.authUserId },
      ),
    );
    const real = expectData<{ id: string }>(
      await api.post(
        '/tickets',
        { site_id: realSite, title: 'ברז מטפטף' },
        { as: owner.authUserId },
      ),
    );

    // Switch on (the default): the demonstration ticket is listed and counted.
    const listedOn = expectData<{ items: { id: string }[] }>(
      await api.get('/tickets', { as: owner.authUserId }),
    ).items.map((row) => row.id);
    expect(listedOn).toEqual(expect.arrayContaining([flagged.id, real.id]));
    const summaryOn = expectData<{ tickets_open: { open: number } }>(
      await api.get('/business-summary', { as: owner.authUserId }),
    );
    expect(summaryOn.tickets_open.open).toBe(2);

    // Switch off: gone from the list and from the counter, for this viewer.
    expectData(
      await api.patch('/me/preferences', { show_demo_data: false }, { as: owner.authUserId }),
    );
    const listedOff = expectData<{ items: { id: string }[] }>(
      await api.get('/tickets', { as: owner.authUserId }),
    ).items.map((row) => row.id);
    expect(listedOff).toContain(real.id);
    expect(listedOff).not.toContain(flagged.id);
    const summaryOff = expectData<{ tickets_open: { open: number } }>(
      await api.get('/business-summary', { as: owner.authUserId }),
    );
    expect(summaryOff.tickets_open.open).toBe(1);
  });

  it('rejects a non-boolean is_demo', async () => {
    const refused = await api.post(
      '/tickets',
      { site_id: realSite, title: 'בדיקה', is_demo: 'כן' },
      { as: office.authUserId },
    );
    expect(refused.status).toBe(422);
    expect(errorCode(refused)).toBe('VALIDATION_FAILED');
  });

  it('lets the office mark an existing ticket after the fact, once, one way only', async () => {
    const ticket = expectData<{ id: string }>(
      await api.post(
        '/tickets',
        { site_id: realSite, title: 'בדיקה אוטומטית 4' },
        { as: accountOwner.authUserId },
      ),
    );
    expect((await isDemoOf(ticket.id)).is_demo).toBe(false);

    // The smoke's sweep: the office marks the portal-created test ticket.
    const marked = expectData<{ id: string; is_demo: boolean }>(
      await api.patch(`/tickets/${ticket.id}/demo`, { is_demo: true }, { as: office.authUserId }),
    );
    expect(marked.is_demo).toBe(true);
    const after = await isDemoOf(ticket.id);
    expect(after.is_demo).toBe(true);
    // The existing history rows stay as written: the table is append-only,
    // and nothing reads it through the demo filter (a ticket opened by id is
    // deliberately unfiltered, DECISIONS.md section 42).
    expect(after.history_demo.length).toBeGreaterThan(0);
    expect(after.history_demo.some(Boolean)).toBe(false);

    // Audited once; a re-mark is a silent no-op, so the sweep can re-run.
    expectData(
      await api.patch(`/tickets/${ticket.id}/demo`, { is_demo: true }, { as: office.authUserId }),
    );
    const { rows: audits } = await pool.query<{ n: number }>(
      `select count(*)::int as n from public.audit_log
        where action = 'ticket.marked_demo' and entity_id = $1`,
      [ticket.id],
    );
    expect(audits[0]!.n).toBe(1);

    // One way only: the flag marks and filters, and nothing un-marks.
    const unmark = await api.patch(
      `/tickets/${ticket.id}/demo`,
      { is_demo: false },
      { as: office.authUserId },
    );
    expect(unmark.status).toBe(422);
    expect((await isDemoOf(ticket.id)).is_demo).toBe(true);
  });
});
