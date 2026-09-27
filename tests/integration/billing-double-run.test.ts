import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { billingPeriodFor } from '@argaman/business-rules';
import { buildRequestContext, runBilling } from '@argaman/server-core';
import type { BillingRunOutcome, Database, SqlExecutor } from '@argaman/server-core';
import type { ChargeType, IsoDate, RequestContext } from '@argaman/shared-types';

import { createTestApi, errorCode, expectData, pgDatabase } from '../helpers/api.ts';
import type { ApiCall, TestApi } from '../helpers/api.ts';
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
 * No double billing for the same month and customer.
 *
 * DECISIONS.md section 2: "already-issued charges never change silently"; a
 * month is billed once, at the terms it started on. Doc 2 section 11: a
 * critical job run twice by mistake creates no duplicate. Every way the run
 * can be repeated is repeated here — one after the other, two at once on two
 * connections, through the endpoint with and without a key, through the
 * service a scheduler would call, and after the plan changed between runs —
 * and each ends with exactly one charge per source, its amount unchanged,
 * and the second run naming what it skipped.
 *
 * There is no scheduled billing job: pg_cron calls only the notification
 * dispatch and the daily maintenance (`20260923100000_scheduled_jobs.sql`,
 * and Staging's `cron.job`, read 2026-09-27). The service-level case below is
 * what such a job would call.
 */

interface RunResult {
  period: { start: string; end: string };
  charges_issued: number;
  already_billed: number;
  skipped: {
    charge_type: string;
    site_id: string;
    source_id: string;
    existing_charge_id: string | null;
    existing_amount: string | null;
  }[];
  issued: { charge_id: string; charge_type: string; source_id: string; amount: string }[];
  problems: { charge_type: string; source_id: string; reason: string }[];
}

let pool: Pool;
let api: TestApi;
let database: Database;

let owner: { employeeId: string; authUserId: string };
let office: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let siteId: string;
let planId: string;

const MARCH = new Date('2026-03-10T08:00:00.000Z');
const PERIOD = billingPeriodFor('2026-03-01' as IsoDate);

const post = (idempotencyKey?: string | null, body: Record<string, unknown> = {}) =>
  api.post(
    '/billing/run',
    { period_start: '2026-03-01', ...body },
    {
      as: owner.authUserId,
      now: MARCH,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
    },
  );

const data = (call: ApiCall) => expectData<RunResult>(call);

interface ChargeRow {
  id: string;
  charge_type: string;
  source_id: string;
  amount: string;
  vat_amount: string;
  plan_snapshot: unknown;
  billing_period_start: string | null;
  updated_at: Date;
}

async function charges(): Promise<ChargeRow[]> {
  const { rows } = await pool.query<ChargeRow>(
    `select id, charge_type::text as charge_type, source_id, amount::text as amount,
            vat_amount::text as vat_amount, plan_snapshot, billing_period_start, updated_at
       from public.charges order by charge_type::text, created_at`,
  );
  return rows;
}

/** One charge per source, whatever happened. */
async function expectOnePerSource(): Promise<void> {
  const { rows } = await pool.query<{ charge_type: string; source: string; n: string }>(
    `select charge_type::text as charge_type,
            case when charge_type = 'plan_monthly'
                 then site_id::text || ' ' || billing_period_start::text
                 else source_id::text end as source,
            count(*)::text as n
       from public.charges group by 1, 2 having count(*) > 1`,
  );
  expect(rows).toEqual([]);
}

/** A reviewed overage, an accepted quote, a resolved SOS and an approved surcharge. */
async function oneOfEverySource(): Promise<Record<Exclude<ChargeType, 'plan_monthly'>, string>> {
  const visitId = await createVisit(pool, siteId, planId, { scheduledDate: '2026-03-02' });
  await assignVisit(pool, visitId, technician.employeeId);
  const ticketId = await createTicket(pool, siteId, {
    visitId,
    createdByEmployeeId: office.employeeId,
  });

  const overage = await pool.query<{ id: string }>(
    `insert into public.time_overages
       (ticket_id, site_id, estimated_extra_minutes, estimated_extra_cost, reason, status,
        tolerance_applied, created_by_employee_id, management_reviewed_by_employee_id,
        management_reviewed_at)
     values ($1, $2, 90, 300, 'פירוק', 'management_reviewed', false, $3, $4, now())
     returning id`,
    [ticketId, siteId, technician.employeeId, owner.employeeId],
  );

  const quote = await pool.query<{ id: string }>(
    `insert into public.quotes
       (site_id, source, description, is_standard, outcome, agreed_price,
        closed_by_employee_id, closed_at, created_by_employee_id)
     values ($1, 'technician_identified', 'החלפת מנוע', true, 'accepted', 1500, $2, now(), $2)
     returning id`,
    [siteId, owner.employeeId],
  );

  const sos = await pool.query<{ id: string }>(
    `insert into public.sos_requests
       (site_id, assigned_employee_id, claimed_by_employee_id, arrival_target_at,
        created_by_employee_id, status, claimed_at, technician_arrived_at,
        technician_departed_at, departure_source, departure_recorded_by_employee_id, resolved_at)
     values ($1, $2, $2, now() + interval '3 hours', $3, 'resolved', now(),
             now() - interval '3 hours', now() - interval '1 hour', 'technician', $2, now())
     returning id`,
    [siteId, technician.employeeId, owner.employeeId],
  );

  const catalog = await pool.query<{ id: string }>(
    `insert into public.maintenance_surcharges (name, amount) values ('פתיחת סתימת צנרת', 400)
     returning id`,
  );
  const surcharge = await pool.query<{ id: string }>(
    `insert into public.surcharge_applications
       (site_id, surcharge_id, ticket_id, name, amount, status, requested_by_employee_id,
        decided_at, approval_channel, recorded_by_employee_id, approver_name)
     values ($1, $2, $3, 'פתיחת סתימת צנרת', 400, 'approved', $4, now(), 'phone', $4, 'מנהל המסעדה')
     returning id`,
    [siteId, catalog.rows[0]!.id, ticketId, office.employeeId],
  );

  return {
    overage: overage.rows[0]!.id,
    quote_work: quote.rows[0]!.id,
    sos: sos.rows[0]!.id,
    surcharge: surcharge.rows[0]!.id,
  };
}

/** A transaction held open on its own connection, for racing another run against. */
async function heldTransaction(): Promise<{
  tx: SqlExecutor;
  commit: () => Promise<void>;
}> {
  const client = await pool.connect();
  await client.query('begin');
  return {
    tx: {
      query: async <TRow>(text: string, params?: readonly unknown[]) =>
        (await client.query<Record<string, unknown>>(text, params as unknown[])).rows as TRow[],
    },
    commit: async () => {
      try {
        await client.query('commit');
      } finally {
        client.release();
      }
    },
  };
}

async function ownerContext(): Promise<RequestContext> {
  return buildRequestContext(database, {
    authUserId: owner.authUserId,
    requestId: randomUUID(),
    idempotencyKey: null,
    now: MARCH,
  });
}

/** How many sessions of this database wait on a lock, polled until `expected` or 30 s. */
async function lockWaiters(expected: number): Promise<number> {
  let count = 0;
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const { rows } = await pool.query<{ n: string }>(
      `select count(*)::text as n from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'`,
    );
    count = Number(rows[0]!.n);
    if (count >= expected) return count;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return count;
}

/** Resolves true once the promise settles, so "still waiting" can be asserted. */
function settled(promise: Promise<unknown>): () => boolean {
  let done = false;
  promise.then(
    () => (done = true),
    () => (done = true),
  );
  return () => done;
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
  office = await createEmployee(pool, 'office_staff');
  technician = await createEmployee(pool, 'technician');
  const customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Bakery branch');
  planId = await createSitePlan(pool, siteId, owner.employeeId, {
    validFrom: '2026-01-01',
    monthlyPrice: '2400.00',
    sosHourlyRate: '400.00',
  });
});

describe('the monthly billing run twice, one after the other', () => {
  it('bills every source once; the second run issues nothing, changes nothing, and names what it skipped', async () => {
    const sources = await oneOfEverySource();

    const first = data(await post());
    expect(first.charges_issued).toBe(5);
    const before = await charges();

    const second = data(await post());
    expect(second.charges_issued).toBe(0);
    expect(second.issued).toEqual([]);
    // The month is named with the charge standing for it. The one-off sources
    // are already billed, so they are no longer pending at all.
    expect(second.already_billed).toBe(1);
    expect(second.skipped).toEqual([
      {
        charge_type: 'plan_monthly',
        site_id: siteId,
        source_id: planId,
        existing_charge_id: first.issued.find((c) => c.charge_type === 'plan_monthly')!.charge_id,
        existing_amount: '2400.00',
      },
    ]);

    // Nothing written, nothing rewritten: same rows, same amounts, same snapshots.
    expect(await charges()).toEqual(before);
    expect(before.map((row) => [row.charge_type, row.amount, row.vat_amount])).toEqual([
      ['overage', '300.00', '54.00'],
      ['plan_monthly', '2400.00', '432.00'],
      ['quote_work', '1500.00', '270.00'],
      ['sos', '800.00', '144.00'],
      ['surcharge', '400.00', '72.00'],
    ]);
    expect(new Set(before.map((row) => row.source_id))).toEqual(
      new Set([planId, ...Object.values(sources)]),
    );
  });
});

describe('two runs at once, on two connections', () => {
  it('lets the database decide a race: the second run waits for the first, then bills nothing', async () => {
    const sources = await oneOfEverySource();
    const context = await ownerContext();

    // The first run writes every charge and holds its transaction open.
    const held = await heldTransaction();
    const first = await runBilling(held.tx, context, { period: PERIOD, siteId: null });
    expect(first.issued).toHaveLength(5);

    // Five more runs start, one per source, each in its own transaction on its
    // own connection. None can see the uncommitted charges, so each gets as
    // far as inserting — and blocks on the unique index.
    const perSource: ChargeType[] = ['plan_monthly', 'overage', 'quote_work', 'sos', 'surcharge'];
    const racers = perSource.map((source) =>
      database.transaction((tx) =>
        runBilling(tx, context, { period: PERIOD, siteId: null, sources: [source] }),
      ),
    );
    const done = racers.map(settled);
    // Wait until all five are genuinely blocked on a lock — reached their
    // insert — rather than for a fixed time, which a busy machine outruns.
    expect(await lockWaiters(5)).toBe(5);
    expect(done.map((isDone) => isDone())).toEqual([false, false, false, false, false]);

    await held.commit();
    const outcomes: BillingRunOutcome[] = await Promise.all(racers);

    for (const [index, outcome] of outcomes.entries()) {
      expect(outcome.issued, perSource[index]).toEqual([]);
      expect(outcome.skipped, perSource[index]).toBe(1);
      const winner = first.issued.find((charge) => charge.chargeType === perSource[index])!;
      expect(outcome.skippedSources[0]).toMatchObject({
        chargeType: perSource[index],
        existingChargeId: winner.chargeId,
        existingAmount: winner.amount,
      });
    }
    expect(outcomes[1]!.skippedSources[0]!.sourceId).toBe(sources.overage);

    expect(await charges()).toHaveLength(5);
    await expectOnePerSource();
  });

  it('bills a month once when two whole runs are sent through the endpoint at the same moment', async () => {
    await oneOfEverySource();

    const [left, right] = await Promise.all([post(randomUUID()), post(randomUUID())]);
    const results = [data(left), data(right)];

    expect(results.map((result) => result.charges_issued).sort()).toEqual([0, 5]);
    expect(await charges()).toHaveLength(5);
    await expectOnePerSource();
  });
});

describe('the endpoint twice', () => {
  it('with the same idempotency key: the second call replays the first answer and runs nothing', async () => {
    const key = randomUUID();
    const first = await post(key);
    const second = await post(key);

    expect(second.status).toBe(first.status);
    expect(data(second)).toEqual(data(first));
    expect((second.body as { meta: { replayed?: boolean } }).meta.replayed).toBe(true);
    expect(await charges()).toHaveLength(1);
  });

  it('with the same key sent twice at once: one runs, the other is told it is in flight or replayed', async () => {
    const key = randomUUID();
    const [left, right] = await Promise.all([post(key), post(key)]);

    const statuses = [left.status, right.status].sort();
    expect(statuses[0]).toBe(200);
    // The loser either found the key claimed and still running (409), or
    // arrived after it finished and got the stored answer (200, replayed).
    expect([200, 409]).toContain(statuses[1]);
    expect(await charges()).toHaveLength(1);
  });

  it('with two different keys: the second run bills nothing and says so', async () => {
    const first = data(await post(randomUUID()));
    const second = data(await post(randomUUID()));

    expect(first.charges_issued).toBe(1);
    expect(second.charges_issued).toBe(0);
    expect(second.already_billed).toBe(1);
    expect(await charges()).toHaveLength(1);
  });

  it('without a key: refused before anything runs', async () => {
    const response = await post(null);
    expect(errorCode(response)).toBe('MISSING_IDEMPOTENCY_KEY');
    expect(await charges()).toEqual([]);
  });
});

describe('the service a scheduled job would call, twice', () => {
  it('bills once and reports the rest as already billed', async () => {
    await oneOfEverySource();
    const context = await ownerContext();

    const first = await database.transaction((tx) =>
      runBilling(tx, context, { period: PERIOD, siteId: null }),
    );
    const second = await database.transaction((tx) =>
      runBilling(tx, context, { period: PERIOD, siteId: null }),
    );

    expect(first.issued).toHaveLength(5);
    expect(second.issued).toEqual([]);
    expect(second.skipped).toBe(1);
    expect(await charges()).toHaveLength(5);
  });
});

describe('a rerun after the plan changed between runs', () => {
  it('keeps the month at the terms it was issued at, and names the charge it did not replace', async () => {
    const first = data(await post(randomUUID()));
    const issued = (await charges())[0]!;

    // The harshest change there is: the version in force on the first of the
    // month is replaced from that same day, at a higher price. A key on the
    // plan version would bill March again at 4,200.
    await pool.query(`update public.site_plans set valid_to = '2026-03-01' where id = $1`, [
      planId,
    ]);
    const newPlanId = await createSitePlan(pool, siteId, owner.employeeId, {
      validFrom: '2026-03-01',
      monthlyPrice: '4200.00',
    });

    const second = data(await post(randomUUID()));

    expect(second.charges_issued).toBe(0);
    expect(second.skipped).toEqual([
      {
        charge_type: 'plan_monthly',
        site_id: siteId,
        source_id: newPlanId,
        existing_charge_id: first.issued[0]!.charge_id,
        existing_amount: '2400.00',
      },
    ]);
    // The issued charge, untouched: amount, VAT, snapshot and last update.
    expect(await charges()).toEqual([issued]);
    expect(issued).toMatchObject({ amount: '2400.00', vat_amount: '432.00' });
    expect((issued.plan_snapshot as { plan: { monthly_price: string } }).plan.monthly_price).toBe(
      '2400.00',
    );
  });
});

describe('the database, whoever writes', () => {
  const insertPlanCharge = (start: string, end: string) =>
    pool.query(
      `insert into public.charges
         (site_id, charge_type, source_id, amount, vat_amount, plan_snapshot,
          billing_period_start, billing_period_end)
       values ($1, 'plan_monthly', $2, 2400, 432, '{}'::jsonb, $3::date, $4::date)`,
      [siteId, planId, start, end],
    );

  it('refuses a second charge for a month already billed, even one whose period starts on another day', async () => {
    await insertPlanCharge('2026-03-01', '2026-03-31');

    // Keyed on the start date alone, as before 2026-09-27, this was accepted.
    await expect(insertPlanCharge('2026-03-02', '2026-03-31')).rejects.toThrow(
      /charges_one_plan_charge_per_month/,
    );
    await expect(insertPlanCharge('2026-03-01', '2026-03-31')).rejects.toThrow(
      /charges_one_plan_charge_per_month/,
    );
    // The next month is its own month.
    await insertPlanCharge('2026-04-01', '2026-04-30');
    expect(await charges()).toHaveLength(2);
  });

  it('refuses a second charge for the same one-off source', async () => {
    const sources = await oneOfEverySource();
    await post(randomUUID());

    for (const [type, sourceId] of Object.entries(sources)) {
      await expect(
        pool.query(
          `insert into public.charges (site_id, charge_type, source_id, amount, vat_amount, plan_snapshot)
           values ($1, $2::public.charge_type, $3, 1, 0.18, '{}'::jsonb)`,
          [siteId, type, sourceId],
        ),
        type,
      ).rejects.toThrow(/charges_one_charge_per_source/);
    }
  });
});
