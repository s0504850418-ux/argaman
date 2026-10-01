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
  /**
   * A resolved call that ran for exactly `minutes` from arrival to departure,
   * and was closed ten hours after the technician left — so a test that
   * passes proves the departure, not the closing, is what is billed
   * (DECISIONS.md sections 32 and 39).
   */
  const resolvedCallOut = async (
    minutes: number,
    compensationDue = false,
    contractTermsId: string | null = null,
  ): Promise<string> => {
    const { rows } = await pool.query<{ id: string }>(
      `insert into public.sos_requests
         (site_id, assigned_employee_id, claimed_by_employee_id, arrival_target_at,
          created_by_employee_id, status, claimed_at, technician_arrived_at,
          technician_departed_at, departure_source, departure_recorded_by_employee_id,
          resolved_at, compensation_due, contract_terms_id)
       values ($1, $2, $2, now() + interval '3 hours', $3, 'resolved', now(),
               now() - interval '10 hours' - ($4 || ' seconds')::interval,
               now() - interval '10 hours', 'technician', $2,
               now(), $5, $6)
       returning id`,
      [
        siteId,
        technician.employeeId,
        ownerAdmin.employeeId,
        String(Math.round(minutes * 60)),
        compensationDue,
        contractTermsId,
      ],
    );
    return rows[0]!.id;
  };

  const setPlanRate = (rate: string | null) =>
    pool.query(`update public.site_plans set sos_hourly_rate = $2 where id = $1`, [
      sitePlanId,
      rate,
    ]);

  const contractTerms = async (
    agreedRate: string | null,
    validFrom = '2026-01-01',
  ): Promise<string> => {
    const { rows } = await pool.query<{ id: string }>(
      `insert into public.site_contract_terms
         (site_id, agreed_sos_rate, valid_from, created_by_employee_id)
       values ($1, $2, $3::date, $4) returning id`,
      [siteId, agreedRate, validFrom, ownerAdmin.employeeId],
    );
    return rows[0]!.id;
  };

  it("bills the owner's acceptance rows through the billing run, before VAT", async () => {
    // DECISIONS.md section 32 as amended 2026-09-27: one rate for the whole call.
    const cases: [string, number, string][] = [
      ['250.00', 90, '375.00'],
      ['400.00', 180, '1200.00'],
      ['200.00', 180, '600.00'],
      ['300.00', 30, '300.00'],
      ['300.00', 80, '400.00'],
    ];
    for (const [rate, minutes, expected] of cases) {
      await setPlanRate(rate);
      const id = await resolvedCallOut(minutes);
      const result = await run(ownerAdmin.authUserId);
      expect(
        result.issued.find((charge) => charge.source_id === id)?.amount,
        `${rate} × ${String(minutes)} min`,
      ).toBe(expected);
    }
  });

  it("reads the contract's agreed rate before the plan's: 500 on a 200 plan, two hours, is 1,000", async () => {
    await setPlanRate('200.00');
    const termsId = await contractTerms('500.00');
    const id = await resolvedCallOut(120, false, termsId);

    const result = await run(ownerAdmin.authUserId);
    expect(result.issued.find((charge) => charge.source_id === id)?.amount).toBe('1000.00');

    const { rows } = await pool.query<{
      plan_snapshot: { source: { details: Record<string, unknown> } };
      description: string;
    }>(
      `select plan_snapshot, description from public.charges
        where charge_type = 'sos' and source_id = $1`,
      [id],
    );
    expect(rows[0]!.plan_snapshot.source.details).toMatchObject({
      rate: '500.00',
      rate_source: 'contract',
      contract_terms_id: termsId,
      departure_source: 'technician',
    });
    expect(rows[0]!.description).toContain('תעריף 500.00 לפי תנאי החוזה של הסניף');
  });

  it("uses the plan's rate when the contract leaves the rate empty — empty is the price list, not zero", async () => {
    await setPlanRate('250.00');
    const termsId = await contractTerms(null);
    const id = await resolvedCallOut(90, false, termsId);
    const result = await run(ownerAdmin.authUserId);
    expect(result.issued.find((charge) => charge.source_id === id)?.amount).toBe('375.00');
  });

  it('bills by the terms the call was opened under, not terms agreed afterwards', async () => {
    await setPlanRate('200.00');
    const first = await contractTerms('500.00', '2026-01-01');
    const id = await resolvedCallOut(60, false, first);
    // New terms from today: they must not reach back into the call.
    await pool.query(
      `update public.site_contract_terms set valid_to = '2026-03-10' where id = $1`,
      [first],
    );
    await contractTerms('900.00', '2026-03-10');

    const result = await run(ownerAdmin.authUserId);
    expect(result.issued.find((charge) => charge.source_id === id)?.amount).toBe('500.00');
  });

  it('prices by the second and says on the charge what it did', async () => {
    await setPlanRate('400.00');
    const id = await resolvedCallOut(90 + 40 / 60);

    const result = await run(ownerAdmin.authUserId);
    // 400 + 400 × (30 min 40 s) / 60 min = 400 + 204.44.
    expect(result.issued.find((charge) => charge.source_id === id)?.amount).toBe('604.44');

    const { rows } = await pool.query<{ description: string }>(
      `select description from public.charges where charge_type = 'sos' and source_id = $1`,
      [id],
    );
    expect(rows[0]!.description).toBe(
      'קריאת חירום — 90 דקות ו־40 שניות מהגעה ליציאה: תעריף 400.00 לפי המסלול, כולל שעה ראשונה, ועוד 30 דקות ו־40 שניות × 400.00 לשעה = 204.44',
    );
  });

  it('bills at the plan rate in force when the call was opened', async () => {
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
          created_by_employee_id, status, claimed_at, technician_arrived_at,
          technician_departed_at, departure_source, departure_recorded_by_employee_id, resolved_at)
       values ($1, $2, $2, '2026-02-20T08:00:00Z', '2026-02-20T11:00:00Z', $3, 'resolved',
               '2026-02-20T09:00:00Z', '2026-02-20T09:00:00Z',
               '2026-02-20T10:00:00Z', 'technician', $2, '2026-02-20T10:00:00Z')
       returning id`,
      [siteId, technician.employeeId, ownerAdmin.employeeId],
    );

    const result = await run(ownerAdmin.authUserId);
    expect(result.issued.find((charge) => charge.source_id === rows[0]!.id)?.amount).toBe('200.00');
  });

  it('freezes the plan it used into the charge snapshot', async () => {
    await setPlanRate('300.00');
    const id = await resolvedCallOut(60);

    await run(ownerAdmin.authUserId);

    const { rows } = await pool.query<{
      plan_snapshot: {
        plan: { sos_hourly_rate: string };
        source: { details: Record<string, unknown> };
      };
    }>(`select plan_snapshot from public.charges where charge_type = 'sos' and source_id = $1`, [
      id,
    ]);
    expect(rows[0]!.plan_snapshot.plan.sos_hourly_rate).toBe('300.00');
    expect(rows[0]!.plan_snapshot.source.details).toMatchObject({
      rate: '300.00',
      rate_source: 'plan',
    });
  });

  it('reports a call with no rate anywhere rather than pricing one', async () => {
    await setPlanRate(null);
    const id = await resolvedCallOut(90);

    const result = await run(ownerAdmin.authUserId);

    expect(result.issued.filter((charge) => charge.charge_type === 'sos')).toEqual([]);
    expect(result.problems.map((problem) => problem.source_id)).toContain(id);
  });

  it('reports a call with no recorded arrival rather than treating it as free', async () => {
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

  it('does not bill a call closed without a departure: it waits for management', async () => {
    // The Staging case: arrived, forgot to sign out, closed seventeen hours later.
    await setPlanRate('250.00');
    const { rows } = await pool.query<{ id: string }>(
      `insert into public.sos_requests
         (site_id, assigned_employee_id, claimed_by_employee_id, arrival_target_at,
          created_by_employee_id, status, claimed_at, technician_arrived_at, resolved_at)
       values ($1, $2, $2, now() + interval '3 hours', $3, 'resolved', now(),
               now() - interval '1063 minutes', now())
       returning id`,
      [siteId, technician.employeeId, ownerAdmin.employeeId],
    );
    const id = rows[0]!.id;

    const result = await run(ownerAdmin.authUserId);

    expect(result.issued.filter((charge) => charge.source_id === id)).toEqual([]);
    const problem = result.problems.find((entry) => entry.source_id === id);
    expect(problem?.reason).toContain('ממתינה להחלטת הנהלה');
    const { rows: charges } = await pool.query(
      `select id from public.charges where charge_type = 'sos' and source_id = $1`,
      [id],
    );
    expect(charges).toEqual([]);
  });

  it('skips, without a problem, a call management decided not to bill', async () => {
    const { rows } = await pool.query<{ id: string }>(
      `insert into public.sos_requests
         (site_id, assigned_employee_id, claimed_by_employee_id, arrival_target_at,
          created_by_employee_id, status, claimed_at, technician_arrived_at, resolved_at,
          billing_waived_at, billing_waived_by_employee_id, billing_waive_reason)
       values ($1, $2, $2, now() + interval '3 hours', $3, 'resolved', now(),
               now() - interval '2 hours', now(), now(), $3, 'ביקור הדגמה')
       returning id`,
      [siteId, technician.employeeId, ownerAdmin.employeeId],
    );
    const result = await run(ownerAdmin.authUserId);
    expect(result.issued.filter((charge) => charge.source_id === rows[0]!.id)).toEqual([]);
    expect(result.problems.map((problem) => problem.source_id)).not.toContain(rows[0]!.id);
  });

  it('bills a call once, however often the run repeats', async () => {
    await setPlanRate('400.00');
    await resolvedCallOut(60);

    await run(ownerAdmin.authUserId);
    await run(ownerAdmin.authUserId);

    const charges = (await chargesFor(siteId)).filter((charge) => charge.charge_type === 'sos');
    expect(charges).toHaveLength(1);
    expect(charges[0]?.amount).toBe('400.00');
  });

  it('carries the late-arrival flag onto the charge, and never an amount', async () => {
    await setPlanRate('400.00');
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

/**
 * The next billing date the plan answers (round 2d part 3, item ג): the
 * server's `next_billing_date` is computed from the run's own conditions, so
 * each case here asks the plan and then runs the billing it predicted —
 * agreement is the whole point of the field.
 */
describe('the next billing date the plan answers', () => {
  const APRIL = new Date('2026-04-05T08:00:00.000Z');
  const MAY = new Date('2026-05-05T08:00:00.000Z');

  async function nextDateOf(site: string): Promise<string | null> {
    const plan = expectData<{ next_billing_date: string | null }>(
      await api.get(`/sites/${site}/plan`, { as: ownerAdmin.authUserId, now: MARCH }),
    );
    return plan.next_billing_date;
  }

  async function april(site: string): Promise<BillingResult> {
    return expectData<BillingResult>(
      await api.post(
        '/billing/run',
        { period_start: '2026-04-01', site_id: site },
        { as: ownerAdmin.authUserId, now: APRIL },
      ),
    );
  }

  it('says exactly what the run then does, case by case', async () => {
    // A plan in force with a price worth billing: the first of next month —
    // and April's run issues its charge.
    expect(await nextDateOf(siteId)).toBe('2026-04-01');
    expect(
      (await april(siteId)).issued.filter((charge) => charge.charge_type === 'plan_monthly'),
    ).toHaveLength(1);

    // A frozen plan worth nothing: no run in sight, and April agrees.
    const customerB = await createCustomer(pool, 'Zero');
    const siteB = await createSite(pool, customerB, 'Zero branch');
    await createSitePlan(pool, siteB, ownerAdmin.employeeId, {
      monthlyPrice: '0.00',
      planType: 'frozen',
    });
    expect(await nextDateOf(siteB)).toBeNull();
    expect((await april(siteB)).charges_issued).toBe(0);

    // A site that is not active is billed never, whatever its plan says —
    // the condition the local derivation this field replaces used to miss.
    const customerC = await createCustomer(pool, 'Dormant');
    const siteC = await createSite(pool, customerC, 'Dormant branch');
    await createSitePlan(pool, siteC, ownerAdmin.employeeId);
    await pool.query(`update public.sites set status = 'frozen' where id = $1`, [siteC]);
    expect(await nextDateOf(siteC)).toBeNull();
    expect((await april(siteC)).charges_issued).toBe(0);

    // A first version starting mid-April: nothing in force on April's first,
    // so the next first-of-month billing is May's — and since finding 3ב
    // (owner approval, 2026-10-01) April's run already issues the prorated
    // partial month, which the plan announces beside the date through
    // `first_prorated_period` so the two facts cannot surprise each other.
    const customerD = await createCustomer(pool, 'Later');
    const siteD = await createSite(pool, customerD, 'Later branch');
    await createSitePlan(pool, siteD, ownerAdmin.employeeId, { validFrom: '2026-04-15' });
    const planD = expectData<{
      next_billing_date: string | null;
      first_prorated_period: { start: string; end: string } | null;
    }>(await api.get(`/sites/${siteD}/plan`, { as: ownerAdmin.authUserId, now: MARCH }));
    expect(planD.next_billing_date).toBe('2026-05-01');
    expect(planD.first_prorated_period).toEqual({ start: '2026-04-15', end: '2026-04-30' });
    const aprilRun = await april(siteD);
    expect(aprilRun.charges_issued).toBe(1);
    expect(aprilRun.issued.map((charge) => charge.charge_type)).toEqual(['plan_monthly']);
    const may = expectData<BillingResult>(
      await api.post(
        '/billing/run',
        { period_start: '2026-05-01', site_id: siteD },
        { as: ownerAdmin.authUserId, now: MAY },
      ),
    );
    expect(may.charges_issued).toBe(1);
    // Once the partial month is billed, the announcement is gone.
    const planAfter = expectData<{ first_prorated_period: unknown }>(
      await api.get(`/sites/${siteD}/plan`, { as: ownerAdmin.authUserId, now: MAY }),
    );
    expect(planAfter.first_prorated_period).toBeNull();
  });
});
