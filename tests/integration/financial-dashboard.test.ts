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
 * The financial dashboard.
 *
 * No frozen document names a single KPI, so what is asserted here is that the
 * dashboard reports the one formula the documents do state — ERD.md section 8's
 * net amount owed per site — plus sums of columns that already exist, and
 * nothing that anybody had to invent.
 */

interface Dashboard {
  period: { from: string | null; to: string | null };
  receivables: {
    outstanding_balance: string;
    by_site: { site_id: string; site_name: string; outstanding_balance: string }[];
  };
  charges: {
    by_type: {
      charge_type: string;
      status: string;
      charge_count: number;
      net_total: string;
      vat_total: string;
    }[];
  };
  expenses: { total: string; by_category: { category_name: string; total: string }[] };
  credit_notes: { issued_total: string; issued_count: number };
}

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };

let siteA: string;
let planA: string;
let siteB: string;
let planB: string;

async function addCharge(
  site: string,
  plan: string,
  options: { amount: string; vat: string; status?: 'unpaid' | 'paid'; period?: string },
): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into public.charges
       (site_id, charge_type, source_id, amount, vat_amount, plan_snapshot, status, paid_at,
        billing_period_start, billing_period_end)
     values ($1, 'plan_monthly', $2, $3::numeric, $4::numeric, '{}'::jsonb, $5, $6,
             $7::date, ($7::date + interval '27 days')::date)
     returning id`,
    [
      site,
      plan,
      options.amount,
      options.vat,
      options.status ?? 'unpaid',
      options.status === 'paid' ? new Date().toISOString() : null,
      options.period ?? '2026-03-01',
    ],
  );
  return rows[0]!.id;
}

async function dashboard(as: string, query = ''): Promise<Dashboard> {
  return expectData<Dashboard>(await api.get(`/financial-dashboard${query}`, { as }));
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
  technician = await createEmployee(pool, 'technician');

  const customerId = await createCustomer(pool, 'Bakery');
  siteA = await createSite(pool, customerId, 'Alpha');
  siteB = await createSite(pool, customerId, 'Beta');
  planA = await createSitePlan(pool, siteA, ownerAdmin.employeeId);
  planB = await createSitePlan(pool, siteB, ownerAdmin.employeeId);
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
});

describe('who may see it', () => {
  it('is management alone', async () => {
    for (const actor of [officeStaff, technician, accountOwner]) {
      const response = await api.get('/financial-dashboard', { as: actor.authUserId });
      expect(response.status).toBe(403);
    }
  });

  it('opens for management', async () => {
    const response = await api.get('/financial-dashboard', { as: ownerAdmin.authUserId });
    expect(response.status).toBe(200);
  });
});

describe('receivables', () => {
  it('reports what each site owes, and the sum of it', async () => {
    await addCharge(siteA, planA, { amount: '2400.00', vat: '432.00' });
    await addCharge(siteB, planB, { amount: '1000.00', vat: '180.00' });

    const data = await dashboard(ownerAdmin.authUserId);

    expect(data.receivables.by_site).toHaveLength(2);
    expect(data.receivables.by_site[0]).toMatchObject({
      site_name: 'Alpha',
      outstanding_balance: '2832.00',
    });
    expect(data.receivables.outstanding_balance).toBe('4012.00');
  });

  it('leaves a settled charge out of the balance', async () => {
    await addCharge(siteA, planA, { amount: '2400.00', vat: '432.00' });
    await addCharge(siteA, planA, {
      amount: '100.00',
      vat: '18.00',
      status: 'paid',
      period: '2026-04-01',
    });

    const data = await dashboard(ownerAdmin.authUserId);

    expect(data.receivables.outstanding_balance).toBe('2832.00');
  });

  it('subtracts credits, which is the formula the ERD states', async () => {
    const chargeId = await addCharge(siteA, planA, { amount: '2400.00', vat: '432.00' });
    await api.post(
      '/credit-notes',
      { site_id: siteA, related_charge_id: chargeId, amount: '332.00', reason: 'פיצוי' },
      { as: ownerAdmin.authUserId },
    );

    const data = await dashboard(ownerAdmin.authUserId);

    expect(data.receivables.outstanding_balance).toBe('2500.00');
    expect(data.credit_notes.issued_count).toBe(1);
    expect(data.credit_notes.issued_total).toBe('332.00');
  });

  it('reports zero rather than nothing when there is no activity at all', async () => {
    const data = await dashboard(ownerAdmin.authUserId);

    expect(data.receivables.outstanding_balance).toBe('0.00');
    expect(data.receivables.by_site).toEqual([]);
    expect(data.expenses.total).toBe('0.00');
    expect(data.credit_notes.issued_total).toBe('0.00');
  });
});

describe('activity in the window', () => {
  it('groups charges by type and status without deriving anything', async () => {
    await addCharge(siteA, planA, { amount: '2400.00', vat: '432.00' });
    await addCharge(siteB, planB, { amount: '1000.00', vat: '180.00', status: 'paid' });

    const data = await dashboard(ownerAdmin.authUserId);

    const unpaid = data.charges.by_type.find((row) => row.status === 'unpaid');
    const paid = data.charges.by_type.find((row) => row.status === 'paid');

    expect(unpaid).toMatchObject({
      charge_type: 'plan_monthly',
      charge_count: 1,
      net_total: '2400.00',
    });
    expect(paid).toMatchObject({
      charge_type: 'plan_monthly',
      charge_count: 1,
      net_total: '1000.00',
    });
  });

  it('totals expenses by category inside the window and not outside it', async () => {
    const { rows } = await pool.query<{ id: string }>(
      `insert into public.expense_categories (name) values ('דלק') returning id`,
    );
    const categoryId = rows[0]!.id;

    await api.post(
      '/expenses',
      { category_id: categoryId, date: '2026-03-10', amount: '120.50' },
      { as: ownerAdmin.authUserId },
    );
    await api.post(
      '/expenses',
      { category_id: categoryId, date: '2026-05-10', amount: '999.00' },
      { as: ownerAdmin.authUserId },
    );

    const data = await dashboard(ownerAdmin.authUserId, '?from=2026-03-01&to=2026-03-31');

    expect(data.expenses.total).toBe('120.50');
    expect(data.expenses.by_category).toEqual([
      { category_name: 'דלק', total: '120.50', expense_count: 1 },
    ]);
  });

  it('keeps the balance as of now even when the window is narrow', async () => {
    // A charge issued outside the window is still owed; receivables are a
    // position, not an activity figure.
    await addCharge(siteA, planA, { amount: '2400.00', vat: '432.00', period: '2026-01-01' });

    const data = await dashboard(ownerAdmin.authUserId, '?from=2026-06-01&to=2026-06-30');

    expect(data.receivables.outstanding_balance).toBe('2832.00');
    expect(data.charges.by_type).toEqual([]);
  });
});
