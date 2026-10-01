import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { monthlyBillingDue, runMonthlyBilling } from '@argaman/server-core';
import type { Database } from '@argaman/server-core';

import { createTestApi, errorCode, expectData, pgDatabase } from '../helpers/api.ts';
import type { ApiCall, TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  createCustomer,
  createEmployee,
  createSite,
  createSitePlan,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * The prorated first month, the completion rule and the automatic run (owner
 * approval 2026-10-01, findings 3א and 3ב), and the read-only preview the
 * confirm dialog reads (finding 14).
 *
 * The approved arithmetic, pinned end to end: a first plan from 16/10 at
 * 1,000 bills 516.13 before VAT, 92.90 VAT, 609.03 in all, for the period
 * 16-31/10 — beside a full November. The completion rule reaches exactly one
 * month back, never before the plan's start, and never a month that already
 * has a charge. The automatic run is the same `runBilling` behind the same
 * unique indexes, so the button an hour later issues nothing twice.
 */

interface RunResult {
  period: { start: string; end: string };
  completion_period: { start: string; end: string } | null;
  charges_issued: number;
  total_amount: string;
  total_with_vat: string;
  already_billed: number;
  skipped: { charge_type: string; source_id: string }[];
  issued: { charge_id: string; charge_type: string; source_id: string; amount: string }[];
  problems: { charge_type: string; source_id: string; reason: string }[];
}

let pool: Pool;
let api: TestApi;
let database: Database;

let owner: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let siteId: string;

/** 06:00 in Jerusalem on the first of a winter month: the auto run's moment. */
const NOVEMBER_FIRST = new Date('2026-11-01T04:00:00.000Z');
const NOVEMBER_FIFTH = new Date('2026-11-05T08:00:00.000Z');
const OCTOBER_TWENTIETH = new Date('2026-10-20T08:00:00.000Z');

const run = (now: Date, body: Record<string, unknown> = {}) =>
  api.post('/billing/run', body, { as: owner.authUserId, now });

const preview = (now: Date, query = '', as?: string) =>
  api.get(`/billing/preview${query}`, { as: as ?? owner.authUserId, now });

const data = (call: ApiCall) => expectData<RunResult>(call);

interface PlanChargeRow {
  amount: string;
  vat_amount: string;
  description: string;
  billing_period_start: string;
  billing_period_end: string;
  source_id: string;
  snapshot: {
    source: { details?: { prorated?: boolean; days_billed?: number; days_in_month?: number } };
  };
}

async function planCharges(): Promise<PlanChargeRow[]> {
  const { rows } = await pool.query<PlanChargeRow>(
    `select amount::text as amount, vat_amount::text as vat_amount, description,
            billing_period_start::text as billing_period_start,
            billing_period_end::text as billing_period_end,
            source_id, plan_snapshot as snapshot
       from public.charges where charge_type = 'plan_monthly'
      order by billing_period_start`,
  );
  return rows;
}

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
  database = pgDatabase(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
  owner = await createEmployee(pool, 'owner_admin');
  technician = await createEmployee(pool, 'technician');
  const customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Bakery branch');
});

describe('the prorated first month (finding 3ב)', () => {
  it('a first plan from 16/10 at 1,000: the next default run bills 516.13 + 92.90 beside a full November', async () => {
    await createSitePlan(pool, siteId, owner.employeeId, {
      validFrom: '2026-10-16',
      monthlyPrice: '1000.00',
    });

    const first = data(await run(NOVEMBER_FIFTH));
    expect(first.charges_issued).toBe(2);
    expect(first.completion_period).toEqual({ start: '2026-10-01', end: '2026-10-31' });
    expect(first.total_amount).toBe('1516.13');
    expect(first.total_with_vat).toBe('1789.03');

    const rows = await planCharges();
    expect(rows).toHaveLength(2);
    const [october, november] = rows;
    expect(october).toMatchObject({
      amount: '516.13',
      vat_amount: '92.90',
      billing_period_start: '2026-10-16',
      billing_period_end: '2026-10-31',
    });
    expect(october!.description).toContain('חיוב יחסי מ-2026-10-16');
    expect(october!.description).toContain('16 מתוך 31 ימים');
    expect(october!.snapshot.source.details).toMatchObject({
      prorated: true,
      days_billed: 16,
      days_in_month: 31,
    });
    expect(november).toMatchObject({
      amount: '1000.00',
      vat_amount: '180.00',
      billing_period_start: '2026-11-01',
      billing_period_end: '2026-11-30',
    });

    // A rerun issues nothing: November is named "already billed"; the
    // completed October is passed over silently, because completing fills a
    // hole and the hole is filled.
    const second = data(await run(NOVEMBER_FIFTH));
    expect(second.charges_issued).toBe(0);
    expect(second.already_billed).toBe(1);
    expect(second.skipped.map((entry) => entry.charge_type)).toEqual(['plan_monthly']);
    expect(await planCharges()).toHaveLength(2);
  });

  it('a plan from the first of the month is a full month, never prorated', async () => {
    await createSitePlan(pool, siteId, owner.employeeId, {
      validFrom: '2026-10-01',
      monthlyPrice: '1000.00',
    });

    const result = data(await run(OCTOBER_TWENTIETH));
    expect(result.charges_issued).toBe(1);
    expect(await planCharges()).toMatchObject([
      { amount: '1000.00', billing_period_start: '2026-10-01', billing_period_end: '2026-10-31' },
    ]);
  });

  it('a mid-month run right after the site joined bills the partial month at once, and November only once more', async () => {
    await createSitePlan(pool, siteId, owner.employeeId, {
      validFrom: '2026-10-16',
      monthlyPrice: '1000.00',
    });

    const october = data(await run(OCTOBER_TWENTIETH));
    expect(october.charges_issued).toBe(1);
    expect((await planCharges())[0]).toMatchObject({ amount: '516.13' });

    // The November run completes nothing (October stands) and bills November.
    const november = data(await run(NOVEMBER_FIFTH));
    expect(november.charges_issued).toBe(1);
    expect(november.already_billed).toBe(0);
    expect(await planCharges()).toHaveLength(2);
  });

  it('a plan swap mid-month on an existing site stays a single full month at the terms of the first (unchanged behaviour)', async () => {
    const originalId = await createSitePlan(pool, siteId, owner.employeeId, {
      validFrom: '2026-07-01',
      monthlyPrice: '2400.00',
    });
    await pool.query(`update public.site_plans set valid_to = '2026-10-10' where id = $1`, [
      originalId,
    ]);
    await createSitePlan(pool, siteId, owner.employeeId, {
      validFrom: '2026-10-10',
      monthlyPrice: '3000.00',
    });

    const result = data(await run(OCTOBER_TWENTIETH, { period_start: '2026-10-01' }));
    expect(result.charges_issued).toBe(1);
    expect(await planCharges()).toMatchObject([
      { amount: '2400.00', source_id: originalId, billing_period_start: '2026-10-01' },
    ]);
  });
});

describe('the completion window (finding 3א)', () => {
  it('reaches one month back and no further', async () => {
    // In force since mid-September, never billed. The November run completes
    // October in full; September stays a bookkeeping question for a person.
    await createSitePlan(pool, siteId, owner.employeeId, {
      validFrom: '2026-09-16',
      monthlyPrice: '1000.00',
    });

    const result = data(await run(NOVEMBER_FIFTH));
    expect(result.charges_issued).toBe(2);
    expect((await planCharges()).map((row) => row.billing_period_start)).toEqual([
      '2026-10-01',
      '2026-11-01',
    ]);

    const refused = await run(NOVEMBER_FIFTH, { period_start: '2026-09-01' });
    expect(errorCode(refused)).toBe('VALIDATION_FAILED');
  });

  it('never bills before the plan starts', async () => {
    await createSitePlan(pool, siteId, owner.employeeId, {
      validFrom: '2026-11-16',
      monthlyPrice: '1000.00',
    });

    const result = data(await run(new Date('2026-11-20T08:00:00.000Z')));
    expect(result.charges_issued).toBe(1);
    expect(await planCharges()).toMatchObject([
      { billing_period_start: '2026-11-16', billing_period_end: '2026-11-30', amount: '500.00' },
    ]);
  });

  it('a run for an explicitly named month completes nothing', async () => {
    await createSitePlan(pool, siteId, owner.employeeId, {
      validFrom: '2026-09-16',
      monthlyPrice: '1000.00',
    });

    const result = data(await run(NOVEMBER_FIFTH, { period_start: '2026-11-01' }));
    expect(result.completion_period).toBeNull();
    expect(result.charges_issued).toBe(1);
    expect((await planCharges()).map((row) => row.billing_period_start)).toEqual(['2026-11-01']);
  });
});

describe('the preview the confirm dialog reads (finding 14)', () => {
  it('prices exactly what the run then issues, and writes nothing at all', async () => {
    await createSitePlan(pool, siteId, owner.employeeId, {
      validFrom: '2026-10-16',
      monthlyPrice: '1000.00',
    });

    const previewed = data(await preview(NOVEMBER_FIFTH));
    expect((previewed as { preview?: boolean }).preview).toBe(true);
    expect(previewed.charges_issued).toBe(2);
    expect(previewed.total_amount).toBe('1516.13');
    expect(previewed.total_with_vat).toBe('1789.03');

    // Rolled back whole: no charge, no audit entry, no event, no delivery.
    expect(await planCharges()).toEqual([]);
    const counts = await pool.query<{ audits: string; events: string; deliveries: string }>(
      `select (select count(*)::text from public.audit_log) as audits,
              (select count(*)::text from public.business_events) as events,
              (select count(*)::text from public.notification_deliveries) as deliveries`,
    );
    expect(counts.rows[0]).toEqual({ audits: '0', events: '0', deliveries: '0' });

    const ran = data(await run(NOVEMBER_FIFTH));
    expect(ran.charges_issued).toBe(previewed.charges_issued);
    expect(ran.total_amount).toBe(previewed.total_amount);
    expect(ran.total_with_vat).toBe(previewed.total_with_vat);
  });

  it('says zero when there is nothing to issue', async () => {
    const previewed = data(await preview(NOVEMBER_FIFTH));
    expect(previewed.charges_issued).toBe(0);
    expect(previewed.total_amount).toBe('0.00');
    expect(previewed.total_with_vat).toBe('0.00');
  });

  it('is gated exactly like the run button', async () => {
    const refused = await preview(NOVEMBER_FIFTH, '', technician.authUserId);
    expect(errorCode(refused)).toBe('ROLE_NOT_PERMITTED');
  });
});

describe('the automatic run (finding 3א)', () => {
  it('monthlyBillingDue picks exactly one UTC instant per season', () => {
    // Winter: Israel is UTC+2, so 04:00 UTC is 06:00 in Jerusalem.
    expect(monthlyBillingDue(new Date('2026-01-01T04:00:00.000Z'))).toBe(true);
    expect(monthlyBillingDue(new Date('2026-01-01T03:00:00.000Z'))).toBe(false);
    // Summer: UTC+3, so the earlier entry is the one that reads 06:00.
    expect(monthlyBillingDue(new Date('2026-07-01T03:00:00.000Z'))).toBe(true);
    expect(monthlyBillingDue(new Date('2026-07-01T04:00:00.000Z'))).toBe(false);
    // Any other day of the month is nobody's run.
    expect(monthlyBillingDue(new Date('2026-01-02T04:00:00.000Z'))).toBe(false);
  });

  it('bills the new month, completes the old, audits as a background job and tells the owner', async () => {
    await createSitePlan(pool, siteId, owner.employeeId, {
      validFrom: '2026-10-16',
      monthlyPrice: '1000.00',
    });

    const summary = await runMonthlyBilling(database, { now: NOVEMBER_FIRST });
    expect(summary).toMatchObject({
      period_start: '2026-11-01',
      completion_period_start: '2026-10-01',
      charges_issued: 2,
      already_billed: 0,
      problems: 0,
      total_amount: '1516.13',
      total_with_vat: '1789.03',
    });

    // The charges audit with no actor: a background job, as the audit_log
    // schema itself describes.
    const audits = await pool.query<{ actor_type: string | null }>(
      `select actor_type::text as actor_type from public.audit_log where action = 'charge.created'`,
    );
    expect(audits.rows).toHaveLength(2);
    expect(audits.rows.every((row) => row.actor_type === null)).toBe(true);

    // The owner reads period, count and totals in the feed.
    const deliveries = await pool.query<{ title: string; body: string; recipient: string }>(
      `select title, body, recipient_employee_id as recipient
         from public.notification_deliveries where channel = 'in_app'`,
    );
    const summaryNote = deliveries.rows.find((row) => row.title === 'הרצת החיובים החודשית הסתיימה');
    expect(summaryNote).toBeDefined();
    expect(summaryNote!.recipient).toBe(owner.employeeId);
    expect(summaryNote!.body).toContain('תקופה 11/2026');
    expect(summaryNote!.body).toContain('2 חיובים');
    expect(summaryNote!.body).toContain('₪1,516.13');
    expect(summaryNote!.body).toContain('₪1,789.03');

    // The button an hour later issues nothing twice.
    const manual = data(await run(new Date('2026-11-01T07:00:00.000Z')));
    expect(manual.charges_issued).toBe(0);
    expect(await planCharges()).toHaveLength(2);
  });

  it('the automatic and the manual run at the same moment still bill the month once', async () => {
    await createSitePlan(pool, siteId, owner.employeeId, {
      validFrom: '2026-10-16',
      monthlyPrice: '1000.00',
    });

    const [auto, manual] = await Promise.all([
      runMonthlyBilling(database, { now: NOVEMBER_FIRST }),
      run(NOVEMBER_FIRST).then(data),
    ]);

    expect(auto.charges_issued + manual.charges_issued).toBe(2);
    expect(await planCharges()).toHaveLength(2);
  });
});
