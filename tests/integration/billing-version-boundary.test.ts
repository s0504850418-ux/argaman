import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  assignVisit,
  createCustomer,
  createEmployee,
  createSite,
  createSitePlan,
  createTicket,
  createVisit,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * Billing across a plan-version boundary (release-gates round, 2026-09-27,
 * item 11).
 *
 * DECISIONS.md §2 (frozen): "The service month is billed at the start of that
 * month … A month is billed once, at the terms it started on." So:
 *
 *   * the subscription of a month is priced by the version in force on its
 *     first day — September at the old terms, October at the new;
 *   * a point item — an emergency call, an overage, a surcharge — is priced
 *     (or, for the last two, snapshotted) by the version in force on its own
 *     business date in Asia/Jerusalem: a call opened at 23:30 on 30.09 in
 *     Israel (20:30Z) is under the old version, one opened at 00:30 on 01.10
 *     (21:30Z — still the 30th in UTC) under the new;
 *   * the quota of a month is the version in force on its first day (§40).
 *
 * A version may start mid-month (nothing in `checkPlanChange` requires the
 * 1st), and then the month it starts in is still billed whole at the terms it
 * started on. No proration: §2 rules it out, and the owner's request to bill
 * "each part" of a crossing month is reported as a conflict, not built.
 *
 * The case is Staging's "מאפיית הבוקר — טלביה": 3,200 a month, 4 visits x 3 h,
 * SOS 300, until 01.10.2026; then 2,400, 4 x 2 h, SOS 250.
 */

const T27 = new Date('2026-09-27T09:00:00.000Z');
const LAST_SECOND_OLD = new Date('2026-09-30T20:59:59.000Z');
const FIRST_SECOND_NEW = new Date('2026-09-30T21:00:00.000Z');
const OCT_2 = new Date('2026-10-02T08:00:00.000Z');

interface RunResult {
  period: { start: string; end: string };
  issued: {
    charge_type: string;
    site_id: string;
    source_id: string;
    amount: string;
    vat_amount: string;
  }[];
  problems: { charge_type: string; source_id: string; reason: string }[];
}

let pool: Pool;
let api: TestApi;
let owner: { employeeId: string; authUserId: string };
let office: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let siteId: string;
let oldPlan: string;
let newPlan: string;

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
  technician = await createEmployee(pool, 'technician');
  const customerId = await createCustomer(pool, 'מאפיית הבוקר');
  siteId = await createSite(pool, customerId, 'טלביה');
  oldPlan = await createSitePlan(pool, siteId, owner.employeeId, {
    validFrom: '2026-03-01',
    validTo: '2026-10-01',
    monthlyPrice: '3200.00',
    visitsPerMonth: 4,
    sosHourlyRate: '300.00',
  });
  newPlan = await createSitePlan(pool, siteId, owner.employeeId, {
    validFrom: '2026-10-01',
    monthlyPrice: '2400.00',
    visitsPerMonth: 4,
    sosHourlyRate: '250.00',
  });
  await pool.query(`update public.site_plans set hours_per_visit = 2.00 where id = $1`, [newPlan]);
});

async function run(now: Date, periodStart?: string): Promise<RunResult> {
  return expectData<RunResult>(
    await api.post('/billing/run', periodStart === undefined ? {} : { period_start: periodStart }, {
      as: owner.authUserId,
      now,
    }),
  );
}

async function snapshotOf(chargeType: string, sourceId: string) {
  const { rows } = await pool.query<{
    amount: string;
    plan_snapshot: { plan: { valid_from: string; monthly_price: string } | null };
  }>(
    `select amount::text as amount, plan_snapshot from public.charges
      where charge_type = $1::public.charge_type and source_id = $2`,
    [chargeType, sourceId],
  );
  return rows[0];
}

/** A resolved call opened at `requestedAt`, an hour on site: priced at exactly its rate. */
async function sosOpenedAt(requestedAt: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into public.sos_requests
       (site_id, assigned_employee_id, claimed_by_employee_id, requested_at, arrival_target_at,
        created_by_employee_id, status, claimed_at, technician_arrived_at,
        technician_departed_at, departure_source, departure_recorded_by_employee_id, resolved_at)
     values ($1, $2, $2, $4::timestamptz, $4::timestamptz + interval '3 hours', $3, 'resolved',
             $4::timestamptz + interval '10 minutes', $4::timestamptz + interval '30 minutes',
             $4::timestamptz + interval '90 minutes', 'technician', $2,
             $4::timestamptz + interval '95 minutes')
     returning id`,
    [siteId, technician.employeeId, office.employeeId, requestedAt],
  );
  return rows[0]!.id;
}

async function ticketOnVisit(date: string): Promise<string> {
  const visitId = await createVisit(pool, siteId, oldPlan, { scheduledDate: date });
  await assignVisit(pool, visitId, technician.employeeId);
  return createTicket(pool, siteId, { visitId, createdByEmployeeId: office.employeeId });
}

async function overageReviewedAt(reviewedAt: Date): Promise<string> {
  const ticketId = await ticketOnVisit('2026-09-29');
  const { rows } = await pool.query<{ id: string }>(
    `insert into public.time_overages
       (ticket_id, site_id, estimated_extra_minutes, estimated_extra_cost, reason, status,
        tolerance_applied, created_by_employee_id, management_reviewed_by_employee_id,
        management_reviewed_at)
     values ($1, $2, 60, 225.00, 'פירוק מסגרת', 'management_reviewed', false, $3, $4, $5)
     returning id`,
    [ticketId, siteId, technician.employeeId, owner.employeeId, reviewedAt.toISOString()],
  );
  return rows[0]!.id;
}

async function surchargeDecidedAt(decidedAt: Date): Promise<string> {
  const ticketId = await ticketOnVisit('2026-09-29');
  const line = await pool.query<{ id: string }>(
    `insert into public.maintenance_surcharges (name, amount)
     values ('פתיחת סתימת צנרת ' || gen_random_uuid()::text, 400.00) returning id`,
  );
  const { rows } = await pool.query<{ id: string }>(
    `insert into public.surcharge_applications
       (site_id, surcharge_id, ticket_id, name, amount, status, requested_by_employee_id,
        decided_at, approval_channel, approver_name, recorded_by_employee_id)
     values ($1, $2, $3, 'פתיחת סתימת צנרת', 400.00, 'approved', $4, $5, 'phone', 'דנה', $4)
     returning id`,
    [siteId, line.rows[0]!.id, ticketId, office.employeeId, decidedAt.toISOString()],
  );
  return rows[0]!.id;
}

describe('the subscription: a month at the terms it started on', () => {
  it('September is billed at the old version: 3,200 + 576 VAT', async () => {
    const result = await run(T27, '2026-09-01');
    const monthly = result.issued.filter((charge) => charge.charge_type === 'plan_monthly');
    expect(monthly).toEqual([
      expect.objectContaining({ source_id: oldPlan, amount: '3200.00', vat_amount: '576.00' }),
    ]);
    expect((await snapshotOf('plan_monthly', oldPlan))?.plan_snapshot.plan?.valid_from).toBe(
      '2026-03-01',
    );
  });

  it('October is billed at the new version: 2,400 + 432 VAT', async () => {
    const result = await run(OCT_2, '2026-10-01');
    const monthly = result.issued.filter((charge) => charge.charge_type === 'plan_monthly');
    expect(monthly).toEqual([
      expect.objectContaining({ source_id: newPlan, amount: '2400.00', vat_amount: '432.00' }),
    ]);
  });

  it('October may be billed from midnight in Israel (21:00Z on 30.09), not a second before', async () => {
    const early = await api.post(
      '/billing/run',
      { period_start: '2026-10-01' },
      { as: owner.authUserId, now: LAST_SECOND_OLD },
    );
    expect(errorCode(early)).toBe('VALIDATION_FAILED');

    // No month named: the month in progress by the Israeli date — October —
    // and, since the owner's completion rule (finding 3א, 2026-10-01), a
    // clock-anchored run also fills the unbilled month before it: September
    // at its own old terms, first, then October at the new.
    const result = await run(FIRST_SECOND_NEW);
    expect(result.period.start).toBe('2026-10-01');
    expect(
      result.issued.filter((charge) => charge.charge_type === 'plan_monthly').map((c) => c.amount),
    ).toEqual(['3200.00', '2400.00']);
  });
});

describe('point items: priced by the version in force on their own business date', () => {
  it('an SOS opened at 23:30 on 30.09 in Israel (20:30Z) is at the old rate, 300', async () => {
    const id = await sosOpenedAt('2026-09-30T20:30:00Z');
    const result = await run(OCT_2);
    expect(result.issued.find((charge) => charge.source_id === id)?.amount).toBe('300.00');
    expect((await snapshotOf('sos', id))?.plan_snapshot.plan?.valid_from).toBe('2026-03-01');
  });

  it('an SOS opened at 00:30 on 01.10 in Israel (21:30Z, still 30.09 in UTC) is at the new rate, 250', async () => {
    const id = await sosOpenedAt('2026-09-30T21:30:00Z');
    const result = await run(OCT_2);
    expect(result.issued.find((charge) => charge.source_id === id)?.amount).toBe('250.00');
    expect((await snapshotOf('sos', id))?.plan_snapshot.plan?.valid_from).toBe('2026-10-01');
  });

  it('an overage carries the version in force on the day it was reviewed', async () => {
    const before = await overageReviewedAt(LAST_SECOND_OLD);
    const after = await overageReviewedAt(FIRST_SECOND_NEW);
    await run(OCT_2);
    // The amount is what was approved either way; the terms frozen with it differ.
    expect(await snapshotOf('overage', before)).toMatchObject({
      amount: '225.00',
      plan_snapshot: { plan: { valid_from: '2026-03-01', monthly_price: '3200.00' } },
    });
    expect(await snapshotOf('overage', after)).toMatchObject({
      amount: '225.00',
      plan_snapshot: { plan: { valid_from: '2026-10-01', monthly_price: '2400.00' } },
    });
  });

  it('a surcharge carries the version in force on the day it was approved', async () => {
    const before = await surchargeDecidedAt(LAST_SECOND_OLD);
    const after = await surchargeDecidedAt(FIRST_SECOND_NEW);
    await run(OCT_2);
    expect((await snapshotOf('surcharge', before))?.plan_snapshot.plan?.valid_from).toBe(
      '2026-03-01',
    );
    expect((await snapshotOf('surcharge', after))?.plan_snapshot.plan?.valid_from).toBe(
      '2026-10-01',
    );
  });
});

describe('the quota: a month at the version in force on its first day', () => {
  const quota = async (period: string) =>
    expectData<{ plan: { id: string } | null; granted_minutes: number | null }>(
      await api.get(`/sites/${siteId}/quota?period=${period}`, { as: office.authUserId, now: T27 }),
    );

  it('September: the old hours, 4 x 3 h; October: the new, 4 x 2 h', async () => {
    expect(await quota('2026-09-01')).toMatchObject({
      plan: { id: oldPlan },
      granted_minutes: 720,
    });
    expect(await quota('2026-10-01')).toMatchObject({
      plan: { id: newPlan },
      granted_minutes: 480,
    });
  });

  it('a month that started with no plan has no quota — and, since finding 3ב, a prorated first charge', async () => {
    // Staging's "משרדי אא": first plan from 30.09.2026. Until 2026-09-27 the
    // quota granted it September's full hours from that plan; the quota stays
    // null (no version in force on the first), but since the owner approved
    // proration (2026-10-01, finding 3ב) the run bills the site's first
    // partial month — one day of 4,400 over 30 — beside the main site's full
    // September at its old terms.
    const late = await createSite(pool, await createCustomer(pool, 'משרדי אא'), 'משרדי אא');
    await createSitePlan(pool, late, owner.employeeId, {
      validFrom: '2026-09-30',
      monthlyPrice: '4400.00',
    });
    const september = expectData<{ plan: unknown; granted_minutes: number | null }>(
      await api.get(`/sites/${late}/quota?period=2026-09-01`, { as: office.authUserId, now: T27 }),
    );
    expect(september).toMatchObject({ plan: null, granted_minutes: null });
    const september2 = await run(T27, '2026-09-01');
    const monthly = september2.issued.filter((charge) => charge.charge_type === 'plan_monthly');
    expect(monthly).toHaveLength(2);
    expect(monthly.find((charge) => charge.site_id === late)).toMatchObject({
      amount: '146.67',
      vat_amount: '26.40',
    });
    expect(monthly.find((charge) => charge.site_id !== late)).toMatchObject({
      source_id: oldPlan,
      amount: '3200.00',
    });
  });
});

describe('a version that starts mid-month (§2: the month is billed whole at the terms it started on)', () => {
  it('is accepted by the plan rules, bills its first month at the old terms, and prices point items by date', async () => {
    // Nothing requires a change to start on the 1st: 15.11, 49 days out.
    const change = await api.post(
      `/sites/${siteId}/plan/change`,
      {
        visits_per_month: 4,
        hours_per_visit: '3.00',
        monthly_price: '3000.00',
        sos_hourly_rate: '200.00',
        valid_from: '2026-11-15',
        change_reason: 'שדרוג באמצע החודש',
      },
      { as: office.authUserId, now: T27 },
    );
    expect(change.status).toBe(201);
    const midMonth = expectData<{ plan: { id: string } }>(change).plan.id;

    const sosBefore = await sosOpenedAt('2026-11-10T08:00:00Z');
    const sosAfter = await sosOpenedAt('2026-11-20T08:00:00Z');

    // November started on the 2,400 version: the whole month at 2,400 — not
    // 14/30 x 2,400 + 16/30 x 3,000 = 2,720.00, which proration would give.
    const november = await run(new Date('2026-11-25T08:00:00Z'), '2026-11-01');
    expect(
      november.issued
        .filter((charge) => charge.charge_type === 'plan_monthly')
        .map((charge) => [charge.source_id, charge.amount]),
    ).toEqual([[newPlan, '2400.00']]);
    // The calls are priced by their own day: 250 before the 15th, 200 after.
    expect(november.issued.find((charge) => charge.source_id === sosBefore)?.amount).toBe('250.00');
    expect(november.issued.find((charge) => charge.source_id === sosAfter)?.amount).toBe('200.00');

    // December is the first month to start on the new version.
    const december = await run(new Date('2026-12-02T08:00:00Z'), '2026-12-01');
    expect(
      december.issued
        .filter((charge) => charge.charge_type === 'plan_monthly')
        .map((charge) => [charge.source_id, charge.amount]),
    ).toEqual([[midMonth, '3000.00']]);

    // The quota follows the same rule: November at 4 x 2 h, December at 4 x 3 h.
    const quota = async (period: string) =>
      expectData<{ plan: { id: string }; granted_minutes: number }>(
        await api.get(`/sites/${siteId}/quota?period=${period}`, {
          as: office.authUserId,
          now: new Date('2026-12-02T08:00:00Z'),
        }),
      );
    expect(await quota('2026-11-01')).toMatchObject({
      plan: { id: newPlan },
      granted_minutes: 480,
    });
    expect(await quota('2026-12-01')).toMatchObject({
      plan: { id: midMonth },
      granted_minutes: 720,
    });
  });
});
