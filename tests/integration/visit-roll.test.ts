import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { rollVisitWindow } from '@argaman/server-core';
import type { Database } from '@argaman/server-core';

import { pgDatabase } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  createCustomer,
  createEmployee,
  createSite,
  createSitePlan,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * The daily roll of the six-month window (DECISIONS.md section 24).
 *
 * `rollVisitWindow` is what `POST /scheduling/generate` always did, lifted
 * out of the route so the maintenance job can call it without a person. Doc 2
 * section 11 asks that a scheduled job be safe to run twice; the generator's
 * determinism and idempotence are proven in `scheduling.test.ts`, so the
 * cases here are about the roll itself: it reaches every active site, it
 * creates nothing the second time, and a frozen or cancelled site is left
 * alone.
 */

let pool: Pool;
let database: Database;
let ownerAdmin: { employeeId: string; authUserId: string };

function today(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
}

async function addPattern(sitePlanId: string): Promise<void> {
  await pool.query(
    `insert into public.recurring_visit_patterns
       (site_plan_id, frequency, day_of_week, start_time_local, duration_minutes,
        anchor_date, interval_days, active)
     values ($1, 'weekly', 0, '09:00', 180, $2::date, null, true)`,
    [sitePlanId, today()],
  );
}

async function visitCount(siteId: string): Promise<number> {
  const { rows } = await pool.query<{ count: string }>(
    `select count(*)::text as count from public.visits where site_id = $1 and deleted_at is null`,
    [siteId],
  );
  return Number(rows[0]!.count);
}

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  database = pgDatabase(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
  ownerAdmin = await createEmployee(pool, 'owner_admin');
});

describe('rollVisitWindow', () => {
  it('fills six months for every active site, and nothing more on the second run', async () => {
    const customerId = await createCustomer(pool);
    const siteA = await createSite(pool, customerId, 'A');
    const siteB = await createSite(pool, customerId, 'B');
    await addPattern(await createSitePlan(pool, siteA, ownerAdmin.employeeId));
    await addPattern(await createSitePlan(pool, siteB, ownerAdmin.employeeId));

    const first = await rollVisitWindow(database, { now: new Date() });

    expect(first.sites).toBe(2);
    // Weekly over six months: 26 or 27 dates per site, never fewer.
    expect(first.visits_created).toBeGreaterThanOrEqual(52);
    expect(await visitCount(siteA)).toBeGreaterThanOrEqual(26);

    const second = await rollVisitWindow(database, { now: new Date() });
    expect(second.visits_created).toBe(0);
    expect(second.sites).toBe(2);
  });

  it('leaves a frozen or cancelled site alone', async () => {
    const customerId = await createCustomer(pool);
    const frozen = await createSite(pool, customerId, 'Frozen');
    await pool.query(`update public.sites set status = 'frozen' where id = $1`, [frozen]);
    await addPattern(await createSitePlan(pool, frozen, ownerAdmin.employeeId));

    const outcome = await rollVisitWindow(database, { now: new Date() });

    expect(outcome.sites).toBe(0);
    expect(await visitCount(frozen)).toBe(0);
  });

  it('can be narrowed to one site, which is what the office button does', async () => {
    const customerId = await createCustomer(pool);
    const siteA = await createSite(pool, customerId, 'A');
    const siteB = await createSite(pool, customerId, 'B');
    await addPattern(await createSitePlan(pool, siteA, ownerAdmin.employeeId));
    await addPattern(await createSitePlan(pool, siteB, ownerAdmin.employeeId));

    const outcome = await rollVisitWindow(database, { now: new Date(), siteId: siteB });

    expect(outcome.sites).toBe(1);
    expect(await visitCount(siteA)).toBe(0);
    expect(await visitCount(siteB)).toBeGreaterThan(0);
  });
});
