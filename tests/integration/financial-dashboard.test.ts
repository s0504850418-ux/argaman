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

/*
 * A credit balance is not a debt (release-gates round, 2026-09-27). The owner's
 * finance screen showed a site in credit under "חובות פתוחים" with a minus sign,
 * and netted it into the total — Staging's "מאפיית הבוקר — טלביה" stands at
 * -98,624.00 (1,475.00 unpaid with VAT, 100,099.00 of credits). The debts and
 * the credits are now reported apart; the netted figure keeps its old meaning.
 */
describe('receivables: the debts and the credits apart', () => {
  interface Split {
    receivables: {
      outstanding_balance: string;
      owed_total: string;
      owed_site_count: number;
      credit_total: string;
      credit_site_count: number;
      by_site: {
        site_id: string;
        site_name: string;
        outstanding_balance: string;
        in_credit: boolean;
      }[];
    };
  }

  it('one site in credit and one owing: the owed total is what the owing one owes', async () => {
    /*
     * Alpha: charged 3,200 + 576 VAT, paid in full, credited 1,000 after the
     * fact — a balance of -1,000. This shape is now historical rather than
     * reachable through the live API: PAYMENT_EXCEEDS_BALANCE (night round
     * 2026-09-28) refuses a full-settlement payment once a credit has
     * already reduced what is owed, which is exactly how this data arose on
     * Staging (DECISIONS.md §31, "left as it is on purpose"). Built directly
     * here, the way that customer's history exists today, so this test keeps
     * covering the dashboard's split display rather than the payment route
     * (which has its own tests in finance.test.ts).
     */
    const alphaCharge = await addCharge(siteA, planA, {
      amount: '3200.00',
      vat: '576.00',
      status: 'paid',
    });
    await pool.query(
      `insert into public.credit_notes (site_id, related_charge_id, amount, reason, issued_by_employee_id)
       values ($1, $2, 1000.00, 'פיצוי', $3)`,
      [siteA, alphaCharge, ownerAdmin.employeeId],
    );
    // Beta owes 1,000 + 180 VAT.
    await addCharge(siteB, planB, { amount: '1000.00', vat: '180.00' });

    const data = (await dashboard(ownerAdmin.authUserId)) as unknown as Split;

    expect(data.receivables.by_site).toEqual([
      { site_id: siteA, site_name: 'Alpha', outstanding_balance: '-1000.00', in_credit: true },
      { site_id: siteB, site_name: 'Beta', outstanding_balance: '1180.00', in_credit: false },
    ]);
    // "חובות פתוחים": Beta's 1,180, not reduced to 180 by Alpha's credit.
    expect(data.receivables.owed_total).toBe('1180.00');
    expect(data.receivables.owed_site_count).toBe(1);
    // "יתרות זכות", shown apart and unsigned.
    expect(data.receivables.credit_total).toBe('1000.00');
    expect(data.receivables.credit_site_count).toBe(1);
    // The old field keeps its meaning — ERD.md §8 netted — for older clients.
    expect(data.receivables.outstanding_balance).toBe('180.00');
  });

  it('lists a site whose only ledger rows are credits', async () => {
    // A credit with no charge behind it, as the ones issued before §31 capped
    // them: before 2026-09-27 the site was missing from the list, and its
    // credit from every total.
    await pool.query(
      `insert into public.credit_notes (site_id, amount, reason, issued_by_employee_id)
       values ($1, 500.00, 'זיכוי ישן', $2)`,
      [siteB, ownerAdmin.employeeId],
    );
    await addCharge(siteA, planA, { amount: '2400.00', vat: '432.00' });

    const data = (await dashboard(ownerAdmin.authUserId)) as unknown as Split;

    expect(data.receivables.by_site.map((row) => [row.site_name, row.outstanding_balance])).toEqual(
      [
        ['Alpha', '2832.00'],
        ['Beta', '-500.00'],
      ],
    );
    expect(data.receivables.owed_total).toBe('2832.00');
    expect(data.receivables.credit_total).toBe('500.00');
  });

  it('is zero both ways with no activity', async () => {
    const data = (await dashboard(ownerAdmin.authUserId)) as unknown as Split;
    expect(data.receivables).toMatchObject({
      owed_total: '0.00',
      owed_site_count: 0,
      credit_total: '0.00',
      credit_site_count: 0,
    });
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

// ---------------------------------------------------------------------------
// Owner instruction 2026-09-27, part D (DECISIONS.md §41): the cash flow, and
// the technician hour cost with its "not enough data" and its manual input.
// ---------------------------------------------------------------------------

async function category(
  name: string,
  costClass: 'direct' | 'fixed',
  fixedKind: 'field_crew' | 'overhead' | null,
  isPayroll = false,
): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into public.expense_categories (name, default_cost_class, default_fixed_kind, is_payroll)
     values ($1, $2, $3, $4) returning id`,
    [name, costClass, fixedKind, isPayroll],
  );
  return rows[0]!.id;
}

async function expense(categoryId: string, date: string, amount: string): Promise<string> {
  return expectData<{ id: string }>(
    await api.post(
      '/expenses',
      { category_id: categoryId, date, amount },
      { as: ownerAdmin.authUserId },
    ),
  ).id;
}

/** A visit that was actually worked, clock to clock. */
async function workedVisit(
  status: 'completed' | 'in_progress' | 'scheduled',
  start: string | null,
  end: string | null,
): Promise<void> {
  await pool.query(
    `insert into public.visits
       (site_id, site_plan_id, scheduled_date, scheduled_start_time, planned_duration_minutes,
        status, actual_start_at, actual_end_at)
     values ($1, $2, '2026-03-10', '09:00', 600, $3, $4::timestamptz, $5::timestamptz)`,
    [siteA, planA, status, start, end],
  );
}

/** An emergency call a technician attended, arrival to departure. */
async function attendedSos(arrived: string, departed: string | null): Promise<void> {
  await pool.query(
    `insert into public.sos_requests
       (site_id, assigned_employee_id, claimed_by_employee_id, created_by_employee_id,
        requested_at, commitment_starts_at, arrival_target_at, status, resolved_at,
        technician_arrived_at, technician_departed_at, departure_source,
        departure_recorded_by_employee_id)
     values ($1, $2, $2, $3,
             $4::timestamptz - interval '1 hour', $4::timestamptz - interval '1 hour',
             $4::timestamptz + interval '2 hours',
             case when $5::timestamptz is null then 'claimed' else 'resolved' end::public.sos_status,
             $5::timestamptz, $4::timestamptz, $5::timestamptz,
             case when $5::timestamptz is null then null else 'technician' end,
             case when $5::timestamptz is null then null else $2::uuid end)`,
    [siteA, technician.employeeId, ownerAdmin.employeeId, arrived, departed],
  );
}

interface HourCost {
  month: string;
  from: string;
  to: string;
  computed: { status: string; amount: string | null; reasons: string[] };
  derivation: {
    field_crew_total: string;
    field_crew_expense_count: number;
    worked_hours: string;
    visit_count: number;
    visit_hours: string;
    sos_count: number;
    sos_hours: string;
  };
  thresholds: { min_field_crew_expenses: number; min_worked_hours: number };
  override: { amount: string; reason: string; set_by_name: string; set_at: string } | null;
  overrides: { amount: string; reason: string }[];
}

async function hourCost(month: string): Promise<HourCost> {
  return expectData<HourCost>(
    await api.get(`/technician-hour-cost?month=${month}`, { as: ownerAdmin.authUserId }),
  );
}

describe('cash flow (תזרים)', () => {
  it('sets money in, gross as received, against money out as recorded — and never calls it profit', async () => {
    const chargeA = await addCharge(siteA, planA, { amount: '2400.00', vat: '432.00' });
    await pool.query(`update public.charges set status = 'paid', paid_at = $2 where id = $1`, [
      chargeA,
      '2026-03-10T09:00:00Z',
    ]);
    await pool.query(
      `insert into public.payments (charge_id, amount, method, recorded_by_employee_id, paid_at)
       values ($1, 2832.00, 'transfer', $2, '2026-03-10T09:00:00Z')`,
      [chargeA, ownerAdmin.employeeId],
    );

    const payroll = await category('שכר', 'fixed', 'field_crew', true);
    const rent = await category('שכירות', 'fixed', 'overhead');
    await expense(payroll, '2026-03-05', '1500.00');
    await expense(rent, '2026-03-01', '500.50');
    await expense(rent, '2026-04-01', '999.00');

    const data = (await dashboard(
      ownerAdmin.authUserId,
      '?from=2026-03-01&to=2026-03-31',
    )) as Dashboard & { cash_flow: Record<string, unknown> };

    expect(data.cash_flow).toEqual({
      money_in: '2832.00',
      money_in_includes_vat: true,
      payment_count: 1,
      // Payroll included: this is management's view.
      money_out: '2000.50',
      expense_count: 2,
      difference: '831.50',
    });
    expect(Object.keys(data.cash_flow).join(' ')).not.toMatch(/profit/);
  });

  it('reports a month that spent more than it received as a negative difference', async () => {
    const rent = await category('שכירות', 'fixed', 'overhead');
    await expense(rent, '2026-03-01', '700.00');

    const data = (await dashboard(
      ownerAdmin.authUserId,
      '?from=2026-03-01&to=2026-03-31',
    )) as Dashboard & { cash_flow: { money_in: string; difference: string } };

    expect(data.cash_flow.money_in).toBe('0.00');
    expect(data.cash_flow.difference).toBe('-700.00');
  });
});

describe('the technician hour cost', () => {
  it('says there is not enough data on an empty month, and gives no number', async () => {
    const data = await hourCost('2026-06');

    expect(data).toMatchObject({ month: '2026-06', from: '2026-06-01', to: '2026-06-30' });
    expect(data.computed).toEqual({
      status: 'insufficient_data',
      amount: null,
      reasons: ['too_few_field_crew_expenses', 'too_few_worked_hours'],
    });
    expect(data.derivation).toMatchObject({
      field_crew_total: '0.00',
      field_crew_expense_count: 0,
      worked_hours: '0.00',
      visit_count: 0,
      sos_count: 0,
    });
    expect(data.thresholds).toEqual({ min_field_crew_expenses: 5, min_worked_hours: 20 });
    expect(data.override).toBeNull();
  });

  it('computes a number from field-crew costs and hours actually worked, and nothing else', async () => {
    const payroll = await category('שכר', 'fixed', 'field_crew', true);
    const vehicle = await category('רכב ודלק', 'fixed', 'field_crew');
    const rent = await category('שכירות', 'fixed', 'overhead');
    const parts = await category('חלקים וחומרים', 'direct', null);

    // Five field-crew rows in March: 10,000.00.
    await expense(payroll, '2026-03-01', '6000.00');
    await expense(payroll, '2026-03-31', '2000.00');
    await expense(vehicle, '2026-03-05', '1000.00');
    await expense(vehicle, '2026-03-12', '600.00');
    await expense(vehicle, '2026-03-19', '400.00');
    // Not field crew, or not March: none of these count.
    await expense(rent, '2026-03-01', '5000.00');
    await expense(parts, '2026-03-02', '300.00');
    await expense(vehicle, '2026-02-28', '777.00');
    await expense(vehicle, '2026-04-01', '888.00');

    // Seven completed visits of three hours: 21 hours. The first starts at
    // 00:30 on 1 March in Jerusalem, which is still 28 February in UTC.
    await workedVisit('completed', '2026-02-28T22:30:00Z', '2026-03-01T01:30:00Z');
    for (const day of ['02', '03', '04', '05', '06', '07']) {
      await workedVisit('completed', `2026-03-${day}T07:00:00Z`, `2026-03-${day}T10:00:00Z`);
    }
    // Planned time is never worked time; nor is a visit still under way, nor
    // one that started in another month.
    await workedVisit('scheduled', null, null);
    await workedVisit('in_progress', '2026-03-08T07:00:00Z', null);
    await workedVisit('completed', '2026-02-27T07:00:00Z', '2026-02-27T17:00:00Z');

    // Two attended emergencies of two hours: 4 hours. One still on site has
    // no departure and counts nothing.
    await attendedSos('2026-03-10T08:00:00Z', '2026-03-10T10:00:00Z');
    await attendedSos('2026-03-11T08:00:00Z', '2026-03-11T10:00:00Z');
    await attendedSos('2026-03-12T08:00:00Z', null);

    const data = await hourCost('2026-03');

    // 10,000.00 over 25 hours.
    expect(data.computed).toEqual({ status: 'computed', amount: '400.00', reasons: [] });
    expect(data.derivation).toEqual({
      field_crew_total: '10000.00',
      field_crew_expense_count: 5,
      worked_hours: '25.00',
      visit_count: 7,
      visit_hours: '21.00',
      sos_count: 2,
      sos_hours: '4.00',
    });
  });

  it('shows a figure typed in beside the computed one, marked as an input, latest in force', async () => {
    const first = expectData<{ month: string; amount: string; set_by_name: string }>(
      await api.post(
        '/technician-hour-cost/overrides',
        { month: '2026-06', amount: '350.00', reason: 'לפי רואה החשבון' },
        { as: ownerAdmin.authUserId },
      ),
    );
    expect(first).toMatchObject({ month: '2026-06', amount: '350.00' });
    expect(first.set_by_name).toBe('owner_admin fixture');

    await api.post(
      '/technician-hour-cost/overrides',
      { month: '2026-06', amount: '365.00', reason: 'תיקון אחרי סגירת החודש' },
      { as: ownerAdmin.authUserId },
    );

    const data = await hourCost('2026-06');
    // The computed side still says what it says: no number.
    expect(data.computed.status).toBe('insufficient_data');
    expect(data.computed.amount).toBeNull();
    expect(data.override).toMatchObject({ amount: '365.00', reason: 'תיקון אחרי סגירת החודש' });
    expect(data.overrides.map((row) => row.amount)).toEqual(['365.00', '350.00']);

    // Another month is untouched.
    expect((await hourCost('2026-07')).override).toBeNull();
  });

  it('refuses an input without a reason, or of nothing', async () => {
    for (const body of [
      { month: '2026-06', amount: '350.00', reason: '  ' },
      { month: '2026-06', amount: '0.00', reason: 'ניסיון' },
      { month: '2026-13', amount: '350.00', reason: 'ניסיון' },
    ]) {
      const response = await api.post('/technician-hour-cost/overrides', body, {
        as: ownerAdmin.authUserId,
      });
      expect(errorCode(response), JSON.stringify(body)).toBe('VALIDATION_FAILED');
    }
  });

  it('never rewrites an input: rows are only ever added', async () => {
    await api.post(
      '/technician-hour-cost/overrides',
      { month: '2026-06', amount: '350.00', reason: 'לפי רואה החשבון' },
      { as: ownerAdmin.authUserId },
    );
    await expect(
      pool.query(`update public.technician_hour_cost_overrides set amount = 1`),
    ).rejects.toMatchObject({ code: '23001' });
    await expect(
      pool.query(`delete from public.technician_hour_cost_overrides`),
    ).rejects.toMatchObject({ code: '23001' });
  });

  it('is management alone, both the figure and the input', async () => {
    for (const actor of [officeStaff, technician, accountOwner]) {
      expect((await api.get('/technician-hour-cost', { as: actor.authUserId })).status).toBe(403);
      const response = await api.post(
        '/technician-hour-cost/overrides',
        { month: '2026-06', amount: '350.00', reason: 'ניסיון' },
        { as: actor.authUserId },
      );
      expect(response.status).toBe(403);
    }
  });

  it('answers for the current month in Jerusalem when none is named', async () => {
    const data = expectData<HourCost>(
      await api.get('/technician-hour-cost', {
        as: ownerAdmin.authUserId,
        // 21:30 UTC on 30 September is 00:30 on 1 October in Israel.
        now: new Date('2026-09-30T21:30:00Z'),
      }),
    );
    expect(data.month).toBe('2026-10');
  });
});
