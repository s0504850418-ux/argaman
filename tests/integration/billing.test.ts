import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  assignVisit,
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
 * The billing run.
 *
 * For money, "safe to run twice" is not a nicety — a second invoice for the
 * same month is a customer ringing up angry. So most of what is asserted here
 * is about what the run does NOT do: bill twice, bill an unreviewed overage,
 * bill a quote nobody accepted, or recalculate a price that was already
 * frozen.
 */

interface BillingResult {
  period: { start: string; end: string };
  charges_issued: number;
  already_billed: number;
  issued: {
    charge_id: string;
    site_id: string;
    charge_type: string;
    source_id: string;
    amount: string;
    vat_amount: string;
    compensation_due: boolean;
  }[];
  problems: { charge_type: string; source_id: string; reason: string }[];
}

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };

let siteId: string;
let sitePlanId: string;

/** A run anchored in March 2026, so the period under test is fixed. */
const MARCH = new Date('2026-03-10T08:00:00.000Z');

async function run(as: string, body: Record<string, unknown> = {}): Promise<BillingResult> {
  return expectData<BillingResult>(
    await api.post('/billing/run', { period_start: '2026-03-01', ...body }, { as, now: MARCH }),
  );
}

async function chargesFor(
  site: string,
): Promise<
  { charge_type: string; amount: string; vat_amount: string; billing_period_start: string | null }[]
> {
  const { rows } = await pool.query<{
    charge_type: string;
    amount: string;
    vat_amount: string;
    billing_period_start: string | null;
  }>(
    `select charge_type::text as charge_type, amount::text as amount,
            vat_amount::text as vat_amount, billing_period_start
       from public.charges where site_id = $1 order by charge_type, created_at`,
    [site],
  );
  return rows;
}

/** An overage that has passed every gate and is ready to be billed. */
async function reviewedOverage(cost = '300.00', tolerance = false): Promise<string> {
  const visitId = await createVisit(pool, siteId, sitePlanId, { scheduledDate: '2026-03-02' });
  await assignVisit(pool, visitId, technician.employeeId);
  const ticketId = await createTicket(pool, siteId, {
    visitId,
    createdByEmployeeId: officeStaff.employeeId,
  });

  const { rows } = await pool.query<{ id: string }>(
    `insert into public.time_overages
       (ticket_id, site_id, estimated_extra_minutes, estimated_extra_cost, reason, status,
        tolerance_applied, created_by_employee_id, management_reviewed_by_employee_id,
        management_reviewed_at)
     values ($1, $2, 90, $3::numeric, 'תנור דרש פירוק', 'management_reviewed', $4, $5, $6, now())
     returning id`,
    [ticketId, siteId, cost, tolerance, technician.employeeId, ownerAdmin.employeeId],
  );
  return rows[0]!.id;
}

async function acceptedQuote(price: string | null = '1500.00'): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into public.quotes
       (site_id, source, description, is_standard, outcome, agreed_price,
        closed_by_employee_id, closed_at, created_by_employee_id)
     values ($1, 'technician_identified', 'החלפת מנוע', true, 'accepted', $2::numeric, $3, now(), $3)
     returning id`,
    [siteId, price, ownerAdmin.employeeId],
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
  sitePlanId = await createSitePlan(pool, siteId, ownerAdmin.employeeId, {
    validFrom: '2026-01-01',
    monthlyPrice: '2400.00',
  });

  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
});

describe('the monthly plan charge', () => {
  it('issues one per site for the month, split into net and VAT', async () => {
    const result = await run(ownerAdmin.authUserId);

    expect(result.period).toEqual({ start: '2026-03-01', end: '2026-03-31' });
    expect(result.charges_issued).toBe(1);

    const charges = await chargesFor(siteId);
    expect(charges).toHaveLength(1);
    expect(charges[0]).toMatchObject({
      charge_type: 'plan_monthly',
      amount: '2400.00',
      vat_amount: '432.00',
      billing_period_start: '2026-03-01',
    });
  });

  it('freezes the plan terms, so a later price change cannot rewrite the invoice', async () => {
    await run(ownerAdmin.authUserId);

    // The plan is superseded at a higher price.
    await pool.query(`update public.site_plans set valid_to = '2026-04-01' where id = $1`, [
      sitePlanId,
    ]);
    await createSitePlan(pool, siteId, ownerAdmin.employeeId, {
      validFrom: '2026-04-01',
      monthlyPrice: '4200.00',
    });

    const { rows } = await pool.query<{ plan_snapshot: { plan: { monthly_price: string } } }>(
      `select plan_snapshot from public.charges where site_id = $1`,
      [siteId],
    );
    expect(rows[0]!.plan_snapshot.plan.monthly_price).toBe('2400.00');
  });

  it('creates nothing on a second run, which is the whole point for money', async () => {
    const first = await run(ownerAdmin.authUserId);
    const second = await run(ownerAdmin.authUserId);

    expect(first.charges_issued).toBe(1);
    expect(second.charges_issued).toBe(0);
    expect(second.already_billed).toBeGreaterThan(0);
    expect(await chargesFor(siteId)).toHaveLength(1);
  });

  it('bills a month once even when the plan changed mid-month', async () => {
    // The plan is replaced on the 15th. The site is still one subscriber
    // owing one monthly amount.
    await pool.query(`update public.site_plans set valid_to = '2026-03-15' where id = $1`, [
      sitePlanId,
    ]);
    await createSitePlan(pool, siteId, ownerAdmin.employeeId, {
      validFrom: '2026-03-15',
      monthlyPrice: '4200.00',
    });

    const result = await run(ownerAdmin.authUserId);

    expect(result.charges_issued).toBe(1);
    const charges = await chargesFor(siteId);
    expect(charges).toHaveLength(1);
    // At the terms the month started on. Nothing in the documents defines
    // proration, so none is invented.
    expect(charges[0]?.amount).toBe('2400.00');
  });

  it('skips a site with no plan version covering the month', async () => {
    const bare = await createSite(pool, await createCustomer(pool, 'Other'), 'No plan yet');

    await run(ownerAdmin.authUserId);

    expect(await chargesFor(bare)).toEqual([]);
  });

  it('skips a plan worth nothing rather than issuing an invoice for zero', async () => {
    const freeSite = await createSite(pool, await createCustomer(pool, 'Free'), 'Frozen site');
    await createSitePlan(pool, freeSite, ownerAdmin.employeeId, {
      validFrom: '2026-01-01',
      monthlyPrice: '0.00',
      planType: 'frozen',
      minVisitsGuaranteed: 2,
    });

    await run(ownerAdmin.authUserId);

    expect(await chargesFor(freeSite)).toEqual([]);
  });

  it('bills only the named site when one is given', async () => {
    const other = await createSite(pool, await createCustomer(pool, 'Other'), 'Other branch');
    await createSitePlan(pool, other, ownerAdmin.employeeId, { validFrom: '2026-01-01' });

    await run(ownerAdmin.authUserId, { site_id: siteId });

    expect(await chargesFor(siteId)).toHaveLength(1);
    expect(await chargesFor(other)).toEqual([]);
  });

  it('defaults to the month in progress on the server clock', async () => {
    const result = expectData<BillingResult>(
      await api.post('/billing/run', {}, { as: ownerAdmin.authUserId, now: MARCH }),
    );
    expect(result.period).toEqual({ start: '2026-03-01', end: '2026-03-31' });
  });
});

describe('overages', () => {
  it('bills one that has passed management review', async () => {
    const overageId = await reviewedOverage('300.00');

    const result = await run(ownerAdmin.authUserId);

    const overageCharge = result.issued.find((charge) => charge.charge_type === 'overage');
    expect(overageCharge).toMatchObject({
      source_id: overageId,
      amount: '300.00',
      vat_amount: '54.00',
    });
  });

  it('leaves an overage that has not been reviewed alone', async () => {
    const visitId = await createVisit(pool, siteId, sitePlanId, { scheduledDate: '2026-03-02' });
    await assignVisit(pool, visitId, technician.employeeId);
    const ticketId = await createTicket(pool, siteId, {
      visitId,
      createdByEmployeeId: officeStaff.employeeId,
    });

    for (const status of ['pending_customer_approval', 'pending_manual_approval', 'approved']) {
      await pool.query(
        `insert into public.time_overages
           (ticket_id, site_id, estimated_extra_minutes, estimated_extra_cost, reason, status,
            created_by_employee_id)
         values ($1, $2, 60, 200, 'טרם אושר', $3::public.overage_status, $4)`,
        [ticketId, siteId, status, technician.employeeId],
      );
    }

    const result = await run(ownerAdmin.authUserId);

    // STATE_MACHINES.md section 4: management review is the last gate before
    // an overage may become a charge.
    expect(result.issued.filter((charge) => charge.charge_type === 'overage')).toEqual([]);
  });

  it('does not bill extra time that fell inside the tolerance', async () => {
    await reviewedOverage('0.00', true);

    const result = await run(ownerAdmin.authUserId);

    expect(result.issued.filter((charge) => charge.charge_type === 'overage')).toEqual([]);
  });

  it('bills one overage once, however often the run repeats', async () => {
    await reviewedOverage('300.00');

    await run(ownerAdmin.authUserId);
    await run(ownerAdmin.authUserId);

    const overageCharges = (await chargesFor(siteId)).filter(
      (charge) => charge.charge_type === 'overage',
    );
    expect(overageCharges).toHaveLength(1);
  });

  it('carries no billing period, because an overage is an occasion not a month', async () => {
    await reviewedOverage('300.00');
    await run(ownerAdmin.authUserId);

    const overageCharge = (await chargesFor(siteId)).find(
      (charge) => charge.charge_type === 'overage',
    );
    expect(overageCharge?.billing_period_start).toBeNull();
  });
});

describe('quotes', () => {
  it('bills an accepted quote at the price that was agreed', async () => {
    const quoteId = await acceptedQuote('1500.00');

    const result = await run(ownerAdmin.authUserId);

    expect(result.issued.find((charge) => charge.charge_type === 'quote_work')).toMatchObject({
      source_id: quoteId,
      amount: '1500.00',
      vat_amount: '270.00',
    });
  });

  it('leaves a pending or declined quote alone', async () => {
    for (const outcome of ['pending', 'declined']) {
      await pool.query(
        `insert into public.quotes
           (site_id, source, description, outcome, agreed_price, closed_by_employee_id, closed_at,
            created_by_employee_id)
         values ($1, 'technician_identified', 'לא נסגר', $2::public.quote_outcome, 900,
                 case when $2 = 'pending' then null else $3::uuid end,
                 case when $2 = 'pending' then null else now() end, $3)`,
        [siteId, outcome, ownerAdmin.employeeId],
      );
    }

    const result = await run(ownerAdmin.authUserId);

    expect(result.issued.filter((charge) => charge.charge_type === 'quote_work')).toEqual([]);
  });

  it('bills an accepted quote once', async () => {
    await acceptedQuote('1500.00');

    await run(ownerAdmin.authUserId);
    await run(ownerAdmin.authUserId);

    expect(
      (await chargesFor(siteId)).filter((charge) => charge.charge_type === 'quote_work'),
    ).toHaveLength(1);
  });
});

describe('SOS', () => {
  /** A resolved call-out that ran for exactly `minutes` on site. */
  const resolvedCallOut = async (minutes: number, compensationDue = false): Promise<string> => {
    const { rows } = await pool.query<{ id: string }>(
      `insert into public.sos_requests
         (site_id, assigned_employee_id, claimed_by_employee_id, arrival_target_at,
          created_by_employee_id, status, claimed_at, technician_arrived_at, resolved_at,
          compensation_due)
       values ($1, $2, $2, now() + interval '3 hours', $3, 'resolved', now(),
               now() - ($4 || ' minutes')::interval, now(), $5)
       returning id`,
      [siteId, technician.employeeId, ownerAdmin.employeeId, String(minutes), compensationDue],
    );
    return rows[0]!.id;
  };

  it("bills the package's call-out fee, which includes the first hour", async () => {
    /*
     * DECISIONS.md section 32 (2026-09-24, replacing section 1): the package's
     * SOS figure is a call-out fee covering the first hour of work. The
     * owner's own examples on the 300 package: 20 minutes and an hour are both
     * 300.
     */
    await pool.query(`update public.site_plans set sos_hourly_rate = '300.00' where id = $1`, [
      sitePlanId,
    ]);
    const short = await resolvedCallOut(20);
    const hour = await resolvedCallOut(60);

    const result = await run(ownerAdmin.authUserId);
    const bySource = new Map(result.issued.map((charge) => [charge.source_id, charge.amount]));

    expect(bySource.get(short)).toBe('300.00');
    expect(bySource.get(hour)).toBe('300.00');
  });

  it('adds 300 for every hour beyond the first, whatever the package', async () => {
    // The owner's third example: two hours on the 300 package are 600.
    await pool.query(`update public.site_plans set sos_hourly_rate = '300.00' where id = $1`, [
      sitePlanId,
    ]);
    const twoHours = await resolvedCallOut(120);
    const result = await run(ownerAdmin.authUserId);
    expect(result.issued.find((charge) => charge.source_id === twoHours)?.amount).toBe('600.00');
  });

  it('adds the same 300 an hour on a dearer package', async () => {
    await pool.query(`update public.site_plans set sos_hourly_rate = '400.00' where id = $1`, [
      sitePlanId,
    ]);
    const id = await resolvedCallOut(180);
    const result = await run(ownerAdmin.authUserId);
    expect(result.issued.find((charge) => charge.source_id === id)?.amount).toBe('1000.00');
  });

  it('prices the part-hour beyond the first by the time worked, and says so on the charge', async () => {
    await pool.query(`update public.site_plans set sos_hourly_rate = '400.00' where id = $1`, [
      sitePlanId,
    ]);
    const id = await resolvedCallOut(90 + 40 / 60);

    const result = await run(ownerAdmin.authUserId);
    // 400 + 300 × (30 min 40 s) / 60 min = 400 + 153.33.
    expect(result.issued.find((charge) => charge.source_id === id)?.amount).toBe('553.33');

    const { rows } = await pool.query<{ description: string }>(
      `select description from public.charges where charge_type = 'sos' and source_id = $1`,
      [id],
    );
    expect(rows[0]!.description).toBe(
      'קריאת חירום — 90 דקות ו־40 שניות: דמי קריאה 400.00 (כולל שעה ראשונה) ועוד 30 דקות ו־40 שניות × 300.00 לשעה = 153.33',
    );
  });

  it('bills at the package rate in force when the call-out was raised', async () => {
    /*
     * Historical correctness, which is the reason the rate lives on the
     * versioned plan rather than in a settings table. The site was on the 200
     * package in February and moved to the 400 package in March; a February
     * call-out billed afterwards still costs the 200 fee.
     */
    await pool.query(
      `update public.site_plans set sos_hourly_rate = '200.00', valid_to = '2026-03-01'
        where id = $1`,
      [sitePlanId],
    );
    await createSitePlan(pool, siteId, ownerAdmin.employeeId, {
      validFrom: '2026-03-01',
      sosHourlyRate: '400.00',
    });

    const { rows } = await pool.query<{ id: string }>(
      `insert into public.sos_requests
         (site_id, assigned_employee_id, claimed_by_employee_id, requested_at, arrival_target_at,
          created_by_employee_id, status, claimed_at, technician_arrived_at, resolved_at)
       values ($1, $2, $2, '2026-02-20T08:00:00Z', '2026-02-20T11:00:00Z', $3, 'resolved',
               '2026-02-20T09:00:00Z', '2026-02-20T09:00:00Z', '2026-02-20T10:00:00Z')
       returning id`,
      [siteId, technician.employeeId, ownerAdmin.employeeId],
    );

    const result = await run(ownerAdmin.authUserId);
    const sos = result.issued.find((charge) => charge.source_id === rows[0]!.id);

    expect(sos?.amount).toBe('200.00');
  });

  it('freezes the rate it used into the charge snapshot', async () => {
    await pool.query(`update public.site_plans set sos_hourly_rate = '300.00' where id = $1`, [
      sitePlanId,
    ]);
    const id = await resolvedCallOut(60);

    await run(ownerAdmin.authUserId);

    const { rows } = await pool.query<{ plan_snapshot: { plan: { sos_hourly_rate: string } } }>(
      `select plan_snapshot from public.charges where charge_type = 'sos' and source_id = $1`,
      [id],
    );
    // A price change next month cannot alter an invoice already sent, and the
    // rate that produced it reads back without re-deriving anything.
    expect(rows[0]!.plan_snapshot.plan.sos_hourly_rate).toBe('300.00');
  });

  it('reports a package with no emergency rate rather than pricing one', async () => {
    await pool.query(`update public.site_plans set sos_hourly_rate = null where id = $1`, [
      sitePlanId,
    ]);
    const id = await resolvedCallOut(90);

    const result = await run(ownerAdmin.authUserId);

    expect(result.issued.filter((charge) => charge.charge_type === 'sos')).toEqual([]);
    expect(result.problems.map((problem) => problem.source_id)).toContain(id);
  });

  it('reports a call-out with no recorded arrival rather than treating it as free', async () => {
    const { rows } = await pool.query<{ id: string }>(
      `insert into public.sos_requests
         (site_id, assigned_employee_id, claimed_by_employee_id, arrival_target_at,
          created_by_employee_id, status, claimed_at, resolved_at)
       values ($1, $2, $2, now() + interval '3 hours', $3, 'resolved', now(), now())
       returning id`,
      [siteId, technician.employeeId, ownerAdmin.employeeId],
    );

    const result = await run(ownerAdmin.authUserId);

    expect(result.issued.filter((charge) => charge.charge_type === 'sos')).toEqual([]);
    expect(result.problems.map((problem) => problem.source_id)).toContain(rows[0]!.id);
  });

  it('bills a call-out once, however often the run repeats', async () => {
    await resolvedCallOut(60);

    await run(ownerAdmin.authUserId);
    await run(ownerAdmin.authUserId);

    const charges = (await chargesFor(siteId)).filter((charge) => charge.charge_type === 'sos');
    expect(charges).toHaveLength(1);
    // A rerun must not change the figure either, not only the count.
    expect(charges[0]?.amount).toBe('400.00');
  });

  it('carries the late-arrival flag onto the charge, and never an amount', async () => {
    /*
     * STATE_MACHINES.md section 3: arriving from the fourth hour onward
     * "triggers an automatic compensation flag on the eventual charges
     * record". The charge is that record, so the flag travels with it — as a
     * flag. What it is worth is an owner_admin judgement recorded as a credit
     * note, and the charge is still the full price until one is issued.
     */
    const late = await resolvedCallOut(60, true);
    const onTime = await resolvedCallOut(60, false);

    const result = await run(ownerAdmin.authUserId);
    const bySource = new Map(result.issued.map((charge) => [charge.source_id, charge]));

    expect(bySource.get(late)?.compensation_due).toBe(true);
    expect(bySource.get(late)?.amount).toBe('400.00');
    expect(bySource.get(onTime)?.compensation_due).toBe(false);

    const { rows } = await pool.query<{ plan_snapshot: { source: Record<string, unknown> } }>(
      `select plan_snapshot from public.charges where charge_type = 'sos' and source_id = $1`,
      [late],
    );
    expect(rows[0]!.plan_snapshot.source['compensation_due']).toBe(true);
  });
});

describe('which month may be billed', () => {
  it('refuses a month that has not started, because billing is in advance and no further', async () => {
    // The run is anchored in March. April's plan version may still change
    // under the thirty-day notice, and an April charge issued now would then
    // block the corrected one as a duplicate of itself.
    const response = await api.post(
      '/billing/run',
      { period_start: '2026-04-01' },
      { as: ownerAdmin.authUserId, now: MARCH },
    );

    expect(errorCode(response)).toBe('VALIDATION_FAILED');
    expect(await chargesFor(siteId)).toEqual([]);
  });

  it('still bills an earlier month, which is a catch-up run', async () => {
    const result = await run(ownerAdmin.authUserId, { period_start: '2026-02-01' });

    expect(result.period.start).toBe('2026-02-01');
    expect(result.charges_issued).toBe(1);
  });
});

describe('who may run it', () => {
  it('is management alone', async () => {
    for (const actor of [officeStaff, technician, accountOwner]) {
      const response = await api.post(
        '/billing/run',
        { period_start: '2026-03-01' },
        { as: actor.authUserId, now: MARCH },
      );
      expect(response.status).toBe(403);
    }
  });

  it('requires an idempotency key like every other business-critical write', async () => {
    const response = await api.post(
      '/billing/run',
      {},
      { as: ownerAdmin.authUserId, idempotencyKey: null, now: MARCH },
    );
    expect(errorCode(response)).toBe('MISSING_IDEMPOTENCY_KEY');
  });
});

describe('a run that touches several sources at once', () => {
  it('issues one charge per source and reports them all', async () => {
    await reviewedOverage('300.00');
    await acceptedQuote('1500.00');

    const result = await run(ownerAdmin.authUserId);

    expect(result.charges_issued).toBe(3);
    expect(new Set(result.issued.map((charge) => charge.charge_type))).toEqual(
      new Set(['plan_monthly', 'overage', 'quote_work']),
    );
    expect(result.problems).toEqual([]);
  });

  it('bills only the sources it was asked for', async () => {
    await reviewedOverage('300.00');

    const result = await run(ownerAdmin.authUserId, { sources: ['overage'] });

    expect(result.issued.map((charge) => charge.charge_type)).toEqual(['overage']);
  });
});
