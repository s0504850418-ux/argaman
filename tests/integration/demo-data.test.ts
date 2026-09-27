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
