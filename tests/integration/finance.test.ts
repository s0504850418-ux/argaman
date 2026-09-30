import { randomUUID } from 'node:crypto';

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
 * Charges, payments and credit notes.
 *
 * Three things are load-bearing and each is checked from the outside here: a
 * charge is read from its frozen snapshot rather than recalculated, a payment
 * settles in full or does not happen, and every financial row belongs to
 * management alone — office_staff included, despite their breadth everywhere
 * else.
 */

interface ChargeRecord {
  id: string;
  site_id: string;
  amount: string;
  vat_amount: string;
  total: string;
  status: string;
  plan_snapshot: { monthly_price?: string } | null;
  payments?: { amount: string; method: string }[];
  credit_notes?: { amount: string; reason: string }[];
}

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let siteEmployee: { customerUserId: string; authUserId: string };
let rivalOwner: { customerUserId: string; authUserId: string };

let siteId: string;
let sitePlanId: string;
let chargeId: string;

/**
 * A charge, inserted directly.
 *
 * The billing run has its own suite; what is under test here is what happens
 * to a charge once it exists, so these are built by hand rather than issued.
 */
async function createCharge(
  options: {
    amount?: string;
    vat?: string;
    status?: 'unpaid' | 'paid';
    periodStart?: string;
    periodEnd?: string;
  } = {},
): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into public.charges
       (site_id, charge_type, source_id, amount, vat_amount, plan_snapshot, description, status,
        paid_at, billing_period_start, billing_period_end)
     values ($1, 'plan_monthly', $2, $3::numeric, $4::numeric, $5::jsonb, $6, $7, $8,
             $9::date, $10::date)
     returning id`,
    [
      siteId,
      sitePlanId,
      options.amount ?? '2400.00',
      options.vat ?? '432.00',
      JSON.stringify({ monthly_price: '2400.00', visits_per_month: 4, valid_from: '2026-01-01' }),
      'מנוי חודשי',
      options.status ?? 'unpaid',
      options.status === 'paid' ? new Date().toISOString() : null,
      // A monthly charge must say which month it covers: the period is the
      // whole basis of the amount, and the uniqueness that stops a month being
      // billed twice is keyed on it.
      options.periodStart ?? '2026-01-01',
      options.periodEnd ?? '2026-01-31',
    ],
  );
  return rows[0]!.id;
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
  siteId = await createSite(pool, customerId, 'Bakery branch');
  sitePlanId = await createSitePlan(pool, siteId, ownerAdmin.employeeId);

  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
  siteEmployee = await createCustomerUser(pool, customerId, 'site_employee', {
    siteIds: [siteId],
  });

  const rivalCustomerId = await createCustomer(pool, 'Deli');
  await createSite(pool, rivalCustomerId, 'Deli branch');
  rivalOwner = await createCustomerUser(pool, rivalCustomerId, 'primary_account_owner');

  chargeId = await createCharge();
});

describe('reading charges', () => {
  it('gives management the charges and the balance underneath them', async () => {
    const data = expectData<{ items: ChargeRecord[]; outstanding_balance: string }>(
      await api.get(`/sites/${siteId}/charges`, { as: ownerAdmin.authUserId }),
    );

    expect(data.items).toHaveLength(1);
    // 2400 net plus 432 VAT, computed from the two stored components rather
    // than stored a third time.
    expect(data.items[0]?.total).toBe('2832.00');
    expect(data.outstanding_balance).toBe('2832.00');
  });

  it('carries the due date the payment-terms trigger stamped (round 2d, item ד)', async () => {
    const { rows } = await pool.query<{ due_date: string }>(
      `select due_date::text as due_date from public.charges where id = $1`,
      [chargeId],
    );
    const stamped = rows[0]!.due_date;
    expect(stamped).toBeTruthy();

    const list = expectData<{ items: (ChargeRecord & { due_date?: string })[] }>(
      await api.get(`/sites/${siteId}/charges`, { as: ownerAdmin.authUserId }),
    );
    expect(list.items[0]?.due_date).toBe(stamped);

    const detail = expectData<{ due_date?: string }>(
      await api.get(`/sites/${siteId}/charges/${chargeId}`, { as: ownerAdmin.authUserId }),
    );
    expect(detail.due_date).toBe(stamped);
  });

  it('reads the frozen snapshot rather than the plan as it is now', async () => {
    // The plan moves on. The charge does not.
    await pool.query(`update public.site_plans set valid_to = '2026-06-01' where id = $1`, [
      sitePlanId,
    ]);

    const data = expectData<{ items: ChargeRecord[] }>(
      await api.get(`/sites/${siteId}/charges`, { as: ownerAdmin.authUserId }),
    );

    expect(data.items[0]?.plan_snapshot?.monthly_price).toBe('2400.00');
    expect(data.items[0]?.amount).toBe('2400.00');
  });

  it('subtracts credits from the balance without touching the charge', async () => {
    await api.post(
      '/credit-notes',
      { site_id: siteId, related_charge_id: chargeId, amount: '332.00', reason: 'איחור בהגעה' },
      { as: ownerAdmin.authUserId },
    );

    const data = expectData<{ items: ChargeRecord[]; outstanding_balance: string }>(
      await api.get(`/sites/${siteId}/charges`, { as: ownerAdmin.authUserId }),
    );

    expect(data.outstanding_balance).toBe('2500.00');
    // The charge itself still says what it always said.
    expect(data.items[0]?.total).toBe('2832.00');
  });

  it('excludes a paid charge from the balance', async () => {
    // A different month: one plan charge per site per period.
    await createCharge({
      amount: '100.00',
      vat: '18.00',
      status: 'paid',
      periodStart: '2026-02-01',
      periodEnd: '2026-02-28',
    });

    const data = expectData<{ outstanding_balance: string }>(
      await api.get(`/sites/${siteId}/charges`, { as: ownerAdmin.authUserId }),
    );

    expect(data.outstanding_balance).toBe('2832.00');
  });

  it('lets the account owner see their own charges', async () => {
    const response = await api.get(`/sites/${siteId}/charges`, { as: accountOwner.authUserId });
    expect(response.status).toBe(200);
  });

  it('refuses a site employee, office staff and a technician alike', async () => {
    for (const actor of [siteEmployee, officeStaff, technician]) {
      const response = await api.get(`/sites/${siteId}/charges`, { as: actor.authUserId });
      expect(response.status).toBe(403);
    }
  });

  it('refuses another customer', async () => {
    const response = await api.get(`/sites/${siteId}/charges`, { as: rivalOwner.authUserId });
    expect(response.status).toBe(403);
  });

  it('does not serve a charge through the wrong site', async () => {
    const otherSite = await createSite(pool, await createCustomer(pool, 'Other'), 'Other branch');

    const response = await api.get(`/sites/${otherSite}/charges/${chargeId}`, {
      as: ownerAdmin.authUserId,
    });

    expect(response.status).toBe(404);
  });
});

describe('recording a payment', () => {
  it('settles the charge and records who took it', async () => {
    const paid = expectData<ChargeRecord>(
      await api.post(
        `/charges/${chargeId}/payment`,
        { amount: '2832.00', method: 'העברה בנקאית', note: 'אסמכתא 4471' },
        { as: ownerAdmin.authUserId },
      ),
    );

    expect(paid.status).toBe('paid');

    const detail = expectData<ChargeRecord>(
      await api.get(`/sites/${siteId}/charges/${chargeId}`, { as: ownerAdmin.authUserId }),
    );
    expect(detail.payments).toHaveLength(1);
    expect(detail.payments?.[0]?.amount).toBe('2832.00');
  });

  it('refuses anything less than the full amount, and says what was expected', async () => {
    const response = await api.post(
      `/charges/${chargeId}/payment`,
      { amount: '1000.00', method: 'מזומן' },
      { as: ownerAdmin.authUserId },
    );

    expect(errorCode(response)).toBe('PARTIAL_PAYMENT_NOT_SUPPORTED');
    // The person recording a bank transfer can see what they mistyped.
    expect((response.body as { error: { message: string } }).error.message).toContain('2832.00');
  });

  it('refuses more than the full amount too', async () => {
    const response = await api.post(
      `/charges/${chargeId}/payment`,
      { amount: '3000.00', method: 'מזומן' },
      { as: ownerAdmin.authUserId },
    );

    expect(errorCode(response)).toBe('PARTIAL_PAYMENT_NOT_SUPPORTED');
  });

  it('refuses a full-settlement payment that would exceed the open balance, once a credit has reduced it', async () => {
    // The Talbia bug on Staging: a credit reduces what the customer owes, but
    // the exact-match rule above still requires a payment of the charge's
    // full face value. Paying it created a negative balance (Argaman owing
    // the customer), which DECISIONS.md §31 never intends. This is the
    // backstop, and it does not touch the credit or rewrite anything.
    expectData(
      await api.post(
        '/credit-notes',
        { site_id: siteId, related_charge_id: chargeId, amount: '332.00', reason: 'איחור בהגעה' },
        { as: ownerAdmin.authUserId },
      ),
    );

    const response = await api.post(
      `/charges/${chargeId}/payment`,
      { amount: '2832.00', method: 'העברה בנקאית' },
      { as: ownerAdmin.authUserId },
    );

    expect(errorCode(response)).toBe('PAYMENT_EXCEEDS_BALANCE');
    expect((response.body as { error: { message: string } }).error.message).toContain('2,500.00');

    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.payments where charge_id = $1`,
      [chargeId],
    );
    expect(Number(rows[0]!.count)).toBe(0);
    const { rows: chargeRows } = await pool.query<{ status: string }>(
      `select status::text as status from public.charges where id = $1`,
      [chargeId],
    );
    expect(chargeRows[0]!.status).toBe('unpaid');
  });

  it('still allows the full-settlement payment when no credit has touched the charge', async () => {
    // The ordinary case, unaffected by the new guard: the open balance equals
    // the charge total, so the exact-match payment is exactly the ceiling.
    const paid = expectData<ChargeRecord>(
      await api.post(
        `/charges/${chargeId}/payment`,
        { amount: '2832.00', method: 'מזומן' },
        { as: ownerAdmin.authUserId },
      ),
    );
    expect(paid.status).toBe('paid');
  });

  it('refuses a second payment on a settled charge', async () => {
    await api.post(
      `/charges/${chargeId}/payment`,
      { amount: '2832.00', method: 'מזומן' },
      { as: ownerAdmin.authUserId },
    );

    const response = await api.post(
      `/charges/${chargeId}/payment`,
      { amount: '2832.00', method: 'מזומן' },
      { as: ownerAdmin.authUserId },
    );

    expect(errorCode(response)).toBe('CONFLICT');
  });

  it('belongs to management alone, office staff included', async () => {
    for (const actor of [officeStaff, technician, accountOwner]) {
      const response = await api.post(
        `/charges/${chargeId}/payment`,
        { amount: '2832.00', method: 'מזומן' },
        { as: actor.authUserId },
      );
      expect(response.status).toBe(403);
    }
  });

  it('replays a retried request instead of recording a second payment', async () => {
    const key = randomUUID();
    const body = { amount: '2832.00', method: 'העברה בנקאית' };

    const first = await api.post(`/charges/${chargeId}/payment`, body, {
      as: ownerAdmin.authUserId,
      idempotencyKey: key,
    });
    const second = await api.post(`/charges/${chargeId}/payment`, body, {
      as: ownerAdmin.authUserId,
      idempotencyKey: key,
    });

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);

    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.payments where charge_id = $1`,
      [chargeId],
    );
    expect(Number(rows[0]!.count)).toBe(1);
  });
});

describe('issuing a credit note', () => {
  it('records the amount and the reason, and belongs to management alone', async () => {
    const created = expectData<{ amount: string; reason: string }>(
      await api.post(
        '/credit-notes',
        { site_id: siteId, amount: '150.00', reason: 'פיצוי על איחור' },
        { as: ownerAdmin.authUserId },
      ),
    );

    expect(created.amount).toBe('150.00');

    for (const actor of [officeStaff, technician, accountOwner]) {
      const response = await api.post(
        '/credit-notes',
        { site_id: siteId, amount: '150.00', reason: 'ניסיון' },
        { as: actor.authUserId },
      );
      expect(response.status).toBe(403);
    }
  });

  it('never computes an amount of its own', async () => {
    // A late SOS arrival flags the charge; what it is worth is a judgement per
    // incident, so the figure has to be supplied.
    const response = await api.post(
      '/credit-notes',
      { site_id: siteId, reason: 'איחור' },
      { as: ownerAdmin.authUserId },
    );

    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('refuses to credit a charge belonging to another site', async () => {
    const otherCustomer = await createCustomer(pool, 'Other');
    const otherSite = await createSite(pool, otherCustomer, 'Other branch');

    const response = await api.post(
      '/credit-notes',
      { site_id: otherSite, related_charge_id: chargeId, amount: '50.00', reason: 'לא שלהם' },
      { as: ownerAdmin.authUserId },
    );

    // A credit issued to one customer must never reduce another's balance.
    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('shows on the charge it was issued against', async () => {
    await api.post(
      '/credit-notes',
      { site_id: siteId, related_charge_id: chargeId, amount: '75.00', reason: 'ויתור' },
      { as: ownerAdmin.authUserId },
    );

    const detail = expectData<ChargeRecord>(
      await api.get(`/sites/${siteId}/charges/${chargeId}`, { as: ownerAdmin.authUserId }),
    );

    expect(detail.credit_notes).toHaveLength(1);
    expect(detail.credit_notes?.[0]?.amount).toBe('75.00');
  });
});

/**
 * The owner's credits list (round 2d part 3, item א): every credit issued,
 * newest first — including the general ones tied to no charge, which until
 * the list existed appeared on no screen at all.
 */
describe('the credits list', () => {
  interface CreditListItem {
    id: string;
    site_id: string;
    site_name: string;
    customer_name: string;
    related_charge_id: string | null;
    amount: string;
    reason: string;
    issued_at: string;
    issued_by_name: string | null;
  }

  async function issue(body: Record<string, unknown>): Promise<string> {
    return expectData<{ id: string }>(
      await api.post('/credit-notes', body, { as: ownerAdmin.authUserId }),
    ).id;
  }

  /**
   * A credit issued yesterday, inserted directly: the table is append-only,
   * so an older row cannot be made by issuing and re-dating.
   */
  async function issuedYesterday(
    ownSiteId: string,
    relatedChargeId: string | null,
    amount: string,
    reason: string,
  ): Promise<string> {
    const { rows } = await pool.query<{ id: string }>(
      `insert into public.credit_notes
         (site_id, related_charge_id, amount, reason, issued_by_employee_id, issued_at)
       values ($1, $2, $3::numeric, $4, $5, now() - interval '1 day')
       returning id`,
      [ownSiteId, relatedChargeId, amount, reason, ownerAdmin.employeeId],
    );
    return rows[0]!.id;
  }

  it('answers newest first, the general credits included, each row with its names', async () => {
    const older = await issuedYesterday(siteId, chargeId, '75.00', 'ויתור על חלק מהחיוב');
    const general = await issue({
      site_id: siteId,
      amount: '40.00',
      reason: 'פיצוי כללי על איחור',
    });

    const page = expectData<{ items: CreditListItem[] }>(
      await api.get('/credit-notes', { as: ownerAdmin.authUserId }),
    );

    expect(page.items.map((note) => note.id)).toEqual([general, older]);
    const first = page.items[0]!;
    expect(first.related_charge_id).toBeNull();
    expect(first.site_name).toBe('Bakery branch');
    expect(first.customer_name).toBe('Bakery');
    expect(first.amount).toBe('40.00');
    expect(first.issued_by_name).not.toBeNull();
    expect(page.items[1]!.related_charge_id).toBe(chargeId);
  });

  it('filters to one site, and pages on the cursor without repeating a row', async () => {
    const otherCustomer = await createCustomer(pool, 'Butcher');
    const otherSite = await createSite(pool, otherCustomer, 'Butcher branch');
    const otherPlan = await createSitePlan(pool, otherSite, ownerAdmin.employeeId);
    // The other site needs a debt for its credit to fit under the ceiling.
    await pool.query(
      `insert into public.charges
         (site_id, charge_type, source_id, amount, vat_amount, plan_snapshot, description, status,
          billing_period_start, billing_period_end)
       values ($1, 'plan_monthly', $2, 100.00, 18.00, '{}'::jsonb, 'מנוי', 'unpaid',
               '2026-02-01'::date, '2026-02-28'::date)`,
      [otherSite, otherPlan],
    );

    await issuedYesterday(siteId, null, '10.00', 'כאן');
    const there = await issue({ site_id: otherSite, amount: '20.00', reason: 'שם' });

    const filtered = expectData<{ items: CreditListItem[] }>(
      await api.get(`/credit-notes?site_id=${otherSite}`, { as: ownerAdmin.authUserId }),
    );
    expect(filtered.items.map((note) => note.id)).toEqual([there]);

    const firstPage = await api.get('/credit-notes?limit=1', { as: ownerAdmin.authUserId });
    const firstItems = expectData<{ items: CreditListItem[] }>(firstPage);
    expect(firstItems.items).toHaveLength(1);
    const cursor = (firstPage.body as { meta?: { next_cursor?: string | null } }).meta?.next_cursor;
    expect(cursor).toBeTruthy();

    const secondItems = expectData<{ items: CreditListItem[] }>(
      await api.get(`/credit-notes?limit=1&cursor=${encodeURIComponent(cursor!)}`, {
        as: ownerAdmin.authUserId,
      }),
    );
    expect(secondItems.items).toHaveLength(1);
    expect(secondItems.items[0]!.id).not.toBe(firstItems.items[0]!.id);
  });

  it('belongs to the owner alone', async () => {
    for (const actor of [officeStaff, technician, accountOwner]) {
      const response = await api.get('/credit-notes', { as: actor.authUserId });
      expect(response.status).toBe(403);
    }
  });
});

/**
 * The cross-customer charges list (round 2d part 3, item ב): one keyset-paged
 * read in place of the screens' per-site sweep and its 25/30-site caps.
 */
describe('the cross-customer charges list', () => {
  interface CrossChargeItem {
    id: string;
    site_id: string;
    site_name: string;
    customer_name: string;
    status: string;
    total: string;
  }

  /** A second customer with a charge of its own, newer than the fixture's. */
  async function otherCustomerCharge(): Promise<{ siteId: string; chargeId: string }> {
    const customer = await createCustomer(pool, 'Butcher');
    const site = await createSite(pool, customer, 'Butcher branch');
    const plan = await createSitePlan(pool, site, ownerAdmin.employeeId);
    const { rows } = await pool.query<{ id: string }>(
      `insert into public.charges
         (site_id, charge_type, source_id, amount, vat_amount, plan_snapshot, description, status,
          billing_period_start, billing_period_end)
       values ($1, 'plan_monthly', $2, 100.00, 18.00, '{}'::jsonb, 'מנוי', 'unpaid',
               '2026-02-01'::date, '2026-02-28'::date)
       returning id`,
      [site, plan],
    );
    return { siteId: site, chargeId: rows[0]!.id };
  }

  it('answers every customer in one list, newest first, each row named', async () => {
    const other = await otherCustomerCharge();

    const page = expectData<{ items: CrossChargeItem[] }>(
      await api.get('/charges', { as: ownerAdmin.authUserId }),
    );

    expect(page.items.map((charge) => charge.id)).toEqual([other.chargeId, chargeId]);
    const first = page.items[0]!;
    expect(first.site_name).toBe('Butcher branch');
    expect(first.customer_name).toBe('Butcher');
    expect(page.items[1]!.site_name).toBe('Bakery branch');
    expect(page.items[1]!.customer_name).toBe('Bakery');
  });

  it('filters by status and by customer, and pages on the cursor', async () => {
    const other = await otherCustomerCharge();
    await createCharge({ status: 'paid', periodStart: '2026-03-01', periodEnd: '2026-03-31' });

    const unpaid = expectData<{ items: CrossChargeItem[] }>(
      await api.get('/charges?status=unpaid', { as: ownerAdmin.authUserId }),
    );
    expect(unpaid.items.map((charge) => charge.id).sort()).toEqual(
      [chargeId, other.chargeId].sort(),
    );

    const bakeryCustomer = await pool.query<{ customer_id: string }>(
      `select customer_id from public.sites where id = $1`,
      [siteId],
    );
    const mine = expectData<{ items: CrossChargeItem[] }>(
      await api.get(`/charges?customer_id=${bakeryCustomer.rows[0]!.customer_id}`, {
        as: ownerAdmin.authUserId,
      }),
    );
    expect(mine.items.every((charge) => charge.site_id === siteId)).toBe(true);
    expect(mine.items.some((charge) => charge.id === other.chargeId)).toBe(false);

    const firstPage = await api.get('/charges?limit=1', { as: ownerAdmin.authUserId });
    const firstItems = expectData<{ items: CrossChargeItem[] }>(firstPage);
    const cursor = (firstPage.body as { meta?: { next_cursor?: string | null } }).meta?.next_cursor;
    expect(cursor).toBeTruthy();
    const secondItems = expectData<{ items: CrossChargeItem[] }>(
      await api.get(`/charges?limit=1&cursor=${encodeURIComponent(cursor!)}`, {
        as: ownerAdmin.authUserId,
      }),
    );
    expect(secondItems.items[0]!.id).not.toBe(firstItems.items[0]!.id);
  });

  it('is employee-only, and the owner alone among the employees', async () => {
    // The account owner reads their own sites' charges; the cross-customer
    // path is refused outright, like every cross path before it.
    for (const actor of [officeStaff, technician, accountOwner, siteEmployee]) {
      const response = await api.get('/charges', { as: actor.authUserId });
      expect(response.status).toBe(403);
    }
  });
});

/**
 * The credit ceiling (DECISIONS.md section 31, as amended 2026-09-24): a
 * credit corrects money the customer owes and never creates money Argaman
 * owes. It may not exceed what is left of the charge it corrects (with VAT,
 * less earlier credits), nor the customer's open balance; there is no
 * override; and the check is atomic. Staging keeps a 99,999 credit issued
 * before the rule, on purpose, as the case the rule exists for.
 */
describe('the credit ceiling', () => {
  async function credit(amount: string, extra: Record<string, unknown> = {}) {
    return api.post(
      '/credit-notes',
      { site_id: siteId, related_charge_id: chargeId, amount, reason: 'תיקון', ...extra },
      { as: ownerAdmin.authUserId },
    );
  }

  it('measures against the charge with VAT: 2,832 passes, 2,832.01 does not', async () => {
    // 2,400 + 432 VAT. Measuring against 2,400 would mix the two figures.
    expect(errorCode(await credit('2832.01'))).toBe('CREDIT_EXCEEDS_CHARGE');
    expect(expectData<{ amount: string }>(await credit('2832.00')).amount).toBe('2832.00');
  });

  it('counts the credits already issued against the charge', async () => {
    expectData(await credit('2000.00'));

    const refused = await credit('900.00');
    expect(errorCode(refused)).toBe('CREDIT_EXCEEDS_CHARGE');
    expect(refused.body).toMatchObject({
      error: { current: { charge_total: '2832.00', remaining: '832.00' } },
    });
    expectData(await credit('832.00'));
  });

  it('has no override: the old approval flag no longer lets a larger credit through', async () => {
    expect(errorCode(await credit('99999.00', { exceeds_charge_approved: true }))).toBe(
      'CREDIT_EXCEEDS_CHARGE',
    );
  });

  it('decides two credits sent at once one after the other', async () => {
    /*
     * The owner's example: a charge of 3,000 and two credits of 2,000. Each
     * passes alone; together they would be 4,000.
     *
     * A timing race is not a test (the harness staggers requests by more than
     * the window), so the race is built by hand: a first credit of 2,000 is
     * written inside a transaction that holds the customer's lock and has not
     * committed. The API's credit of 2,000 must wait for it and then refuse.
     * Without the lock it would read the charge as untouched and pass —
     * which is exactly how this test was checked to fail.
     */
    const bigCharge = await createCharge({
      amount: '3000.00',
      vat: '0.00',
      periodStart: '2026-02-01',
      periodEnd: '2026-02-28',
    });
    const { rows: siteRows } = await pool.query<{ customer_id: string }>(
      `select customer_id from public.sites where id = $1`,
      [siteId],
    );

    const holder = await pool.connect();
    let settled = false;
    let pending: Promise<{ status: number; body: unknown }>;
    try {
      await holder.query('begin');
      await holder.query(`select pg_advisory_xact_lock(hashtextextended($1, 0))`, [
        `customer-balance:${siteRows[0]!.customer_id}`,
      ]);
      await holder.query(
        `insert into public.credit_notes (site_id, related_charge_id, amount, reason, issued_by_employee_id)
         values ($1, $2, 2000, 'הראשון', $3)`,
        [siteId, bigCharge, ownerAdmin.employeeId],
      );

      pending = api.post(
        '/credit-notes',
        { site_id: siteId, related_charge_id: bigCharge, amount: '2000.00', reason: 'השני' },
        { as: ownerAdmin.authUserId },
      );
      void pending.then(() => {
        settled = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 400));
      // Still waiting for the lock: it has not decided on a stale remainder.
      expect(settled).toBe(false);

      await holder.query('commit');
    } finally {
      holder.release();
    }

    expect(errorCode(await pending!)).toBe('CREDIT_EXCEEDS_CHARGE');
    const { rows } = await pool.query<{ total: string }>(
      `select sum(amount)::text as total from public.credit_notes where related_charge_id = $1`,
      [bigCharge],
    );
    expect(rows[0]!.total).toBe('2000.00');
  });

  it("caps a credit tied to no charge at the customer's open balance", async () => {
    // One unpaid charge of 2,832 with VAT is everything this customer owes.
    const general = (amount: string) =>
      api.post(
        '/credit-notes',
        { site_id: siteId, amount, reason: 'מחווה' },
        { as: ownerAdmin.authUserId },
      );

    expect(errorCode(await general('2832.01'))).toBe('CREDIT_EXCEEDS_BALANCE');
    expectData(await general('2832.00'));
    // The balance is now zero: nothing more can be credited anywhere.
    expect(errorCode(await general('1.00'))).toBe('CREDIT_EXCEEDS_BALANCE');
    expect(errorCode(await credit('1.00'))).toBe('CREDIT_EXCEEDS_BALANCE');
  });

  it('refuses a credit on a charge the customer has already paid, when nothing else is owed', async () => {
    const paid = await createCharge({
      status: 'paid',
      periodStart: '2026-03-01',
      periodEnd: '2026-03-31',
    });
    // Settle the other, unpaid charge too, so the customer owes nothing.
    await pool.query(`update public.charges set status = 'paid', paid_at = now() where id = $1`, [
      chargeId,
    ]);

    const response = await api.post(
      '/credit-notes',
      { site_id: siteId, related_charge_id: paid, amount: '100.00', reason: 'אחרי תשלום' },
      { as: ownerAdmin.authUserId },
    );
    expect(errorCode(response)).toBe('CREDIT_EXCEEDS_BALANCE');
  });

  it('shows the credited total on the charge, and when credits exceed it', async () => {
    expectData(await credit('100.00'));
    const detail = expectData<
      ChargeRecord & { credited_total: string; credits_exceed_charge: boolean }
    >(await api.get(`/sites/${siteId}/charges/${chargeId}`, { as: ownerAdmin.authUserId }));
    expect(detail).toMatchObject({ credited_total: '100.00', credits_exceed_charge: false });

    // A credit written before the rule (the Staging 99,999 case) is shown as one.
    await pool.query(
      `insert into public.credit_notes (site_id, related_charge_id, amount, reason, issued_by_employee_id)
       values ($1, $2, 99999, 'לפני הכלל', $3)`,
      [siteId, chargeId, ownerAdmin.employeeId],
    );
    const after = expectData<ChargeRecord & { credits_exceed_charge: boolean }>(
      await api.get(`/sites/${siteId}/charges/${chargeId}`, { as: ownerAdmin.authUserId }),
    );
    expect(after.credits_exceed_charge).toBe(true);
  });
});
