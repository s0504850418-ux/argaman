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
    charge_count: number;
    net_total: string;
    vat_total: string;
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
    // The one figure the home screen shows: every charge created, before VAT,
    // whatever its status. Not a receipt.
    expect(data.charges).toMatchObject({
      charge_count: 2,
      net_total: '3400.00',
      vat_total: '612.00',
    });
  });

  it('bounds the window by the business day in Jerusalem, not by UTC', async () => {
    // 21:30 UTC on 30 September is 00:30 on 1 October in Israel (summer
    // time), so a charge created then belongs to October. A UTC comparison
    // would put it in September.
    const octoberCharge = await addCharge(siteA, planA, {
      amount: '100.00',
      vat: '18.00',
      period: '2026-10-01',
    });
    await pool.query(
      `update public.charges set created_at = '2026-09-30T21:30:00Z' where id = $1`,
      [octoberCharge],
    );
    // And 20:30 UTC on 30 September is still 23:30 on 30 September there.
    const septemberCharge = await addCharge(siteB, planB, {
      amount: '200.00',
      vat: '36.00',
      period: '2026-09-01',
    });
    await pool.query(
      `update public.charges set created_at = '2026-09-30T20:30:00Z' where id = $1`,
      [septemberCharge],
    );

    const september = await dashboard(ownerAdmin.authUserId, '?from=2026-09-01&to=2026-09-30');
    expect(september.charges).toMatchObject({ charge_count: 1, net_total: '200.00' });

    const october = await dashboard(ownerAdmin.authUserId, '?from=2026-10-01&to=2026-10-31');
    expect(october.charges).toMatchObject({ charge_count: 1, net_total: '100.00' });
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

/*
 * Receipts and expected billing, added 2026-09-23 on the owner's instruction:
 * "charges" and "money received" are two numbers and stay two; the expected
 * figure is what the plans in force bill, never a lead or a quote.
 */
describe('receipts', () => {
  async function pay(chargeId: string, amount: string, paidAt: string): Promise<void> {
    await pool.query(
      `update public.charges set status = 'paid', paid_at = $2::timestamptz where id = $1`,
      [chargeId, paidAt],
    );
    await pool.query(
      `insert into public.payments (charge_id, amount, method, recorded_by_employee_id, paid_at)
       values ($1, $2::numeric, 'transfer', $3, $4::timestamptz)`,
      [chargeId, amount, ownerAdmin.employeeId, paidAt],
    );
  }

  it('sums the payments inside the window, per site, separately from charges', async () => {
    const chargeA = await addCharge(siteA, planA, { amount: '2400.00', vat: '432.00' });
    const chargeB = await addCharge(siteB, planB, { amount: '1000.00', vat: '180.00' });
    await addCharge(siteA, planA, { amount: '500.00', vat: '90.00', period: '2026-04-01' });
    await pay(chargeA, '2832.00', '2026-03-10T09:00:00Z');
    await pay(chargeB, '1180.00', '2026-05-02T09:00:00Z');

    const data = (await dashboard(
      ownerAdmin.authUserId,
      '?from=2026-03-01&to=2026-03-31',
    )) as Dashboard & {
      receipts: {
        total: string;
        net_total: string;
        vat_total: string;
        payment_count: number;
        by_site: { site_name: string; total: string; payment_count: number }[];
        items: { charge_id: string; amount: string; net_amount: string; vat_amount: string }[];
      };
    };

    expect(data.receipts.total).toBe('2832.00');
    // The same money before VAT, read from the charge the payment settled —
    // not the gross divided by a rate.
    expect(data.receipts.net_total).toBe('2400.00');
    expect(data.receipts.vat_total).toBe('432.00');
    expect(data.receipts.items[0]).toMatchObject({ net_amount: '2400.00', vat_amount: '432.00' });
    expect(data.receipts.payment_count).toBe(1);
    expect(data.receipts.by_site).toEqual([
      { site_id: siteA, site_name: 'Alpha', total: '2832.00', payment_count: 1 },
    ]);
    expect(data.receipts.items[0]).toMatchObject({ charge_id: chargeA, amount: '2832.00' });
    // The unpaid charge of April is a charge, not a receipt.
    expect(data.receivables.outstanding_balance).toBe('590.00');
  });

  it('places a payment in the month it was received in Jerusalem', async () => {
    const chargeA = await addCharge(siteA, planA, { amount: '2400.00', vat: '432.00' });
    // 21:30 UTC on 30 September: 00:30 on 1 October in Israel.
    await pay(chargeA, '2832.00', '2026-09-30T21:30:00Z');

    const september = (await dashboard(
      ownerAdmin.authUserId,
      '?from=2026-09-01&to=2026-09-30',
    )) as Dashboard & { receipts: { payment_count: number } };
    const october = (await dashboard(
      ownerAdmin.authUserId,
      '?from=2026-10-01&to=2026-10-31',
    )) as Dashboard & { receipts: { payment_count: number } };

    expect(september.receipts.payment_count).toBe(0);
    expect(october.receipts.payment_count).toBe(1);
  });
});

describe('expected billing', () => {
  it('is the monthly price of every plan in force on an active site, and nothing else', async () => {
    // planA and planB carry the fixture's 2400.00 each. A frozen plan at zero
    // is listed and not counted, exactly as billing skips it.
    const customerId = await createCustomer(pool, 'Frozen Ltd');
    const frozenSite = await createSite(pool, customerId, 'Cold');
    await createSitePlan(pool, frozenSite, ownerAdmin.employeeId, {
      planType: 'frozen',
      monthlyPrice: '0.00',
      minVisitsGuaranteed: 2,
    });
    // A plan that has not started yet is not in force.
    const laterSite = await createSite(pool, customerId, 'Later');
    await createSitePlan(pool, laterSite, ownerAdmin.employeeId, { validFrom: '2099-01-01' });

    const data = (await dashboard(ownerAdmin.authUserId)) as Dashboard & {
      expected_billing: {
        monthly_total: string;
        plan_count: number;
        by_site: { site_name: string; monthly_price: string; billable: boolean }[];
      };
    };

    expect(data.expected_billing.monthly_total).toBe('4800.00');
    expect(data.expected_billing.plan_count).toBe(2);
    expect(data.expected_billing.by_site.map((row) => [row.site_name, row.billable])).toEqual([
      ['Alpha', true],
      ['Beta', true],
      ['Cold', false],
    ]);
  });
});
