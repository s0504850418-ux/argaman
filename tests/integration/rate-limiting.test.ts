import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { RATE_LIMIT_POLICIES, runMaintenance, withJobRun } from '@argaman/server-core';

import { createTestApi, errorCode, pgDatabase } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  assignVisit,
  createCustomer,
  createCustomerUser,
  createEmployee,
  createSite,
  createSitePlan,
  createVisit,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * Throttling, against the real counter table.
 *
 * The unit suite proves the policy table names real routes and that windows are
 * computed the same way on every instance. What only a database can prove is
 * the part that matters: that the count is shared, that it is per actor, and
 * that a refusal actually refuses — a limit held in an Edge Function's memory
 * would pass every test above and none of these.
 */

let pool: Pool;
let api: TestApi;

let officeStaff: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let otherOwner: { customerUserId: string; authUserId: string };

let siteId: string;

/** The SOS limit is the tightest, which makes it the cheapest one to reach. */
const SOS_POLICY = RATE_LIMIT_POLICIES['POST /sos']!;

async function openSos(as: string, at?: Date) {
  return api.post(
    '/sos',
    { site_id: siteId, description: 'המקרר הפסיק לקרר' },
    { as, ...(at === undefined ? {} : { now: at }) },
  );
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

  const ownerAdmin = await createEmployee(pool, 'owner_admin');
  officeStaff = await createEmployee(pool, 'office_staff');
  technician = await createEmployee(pool, 'technician');

  const customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Bakery branch');
  const sitePlanId = await createSitePlan(pool, siteId, ownerAdmin.employeeId);
  const visitId = await createVisit(pool, siteId, sitePlanId);
  // The SOS router needs assignment history to find the site's technician.
  await assignVisit(pool, visitId, technician.employeeId);

  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
  otherOwner = await createCustomerUser(pool, customerId, 'primary_account_owner', {
    fullName: 'בעל חשבון שני',
  });
});

describe('a limited endpoint', () => {
  it('serves the whole allowance and refuses the request after it', async () => {
    const at = new Date('2026-03-10T08:10:00.000Z');

    for (let attempt = 0; attempt < SOS_POLICY.limit; attempt += 1) {
      const response = await openSos(accountOwner.authUserId, at);
      expect(response.status, `attempt ${String(attempt + 1)} should have been served`).toBe(201);
    }

    const refused = await openSos(accountOwner.authUserId, at);

    expect(refused.status).toBe(429);
    expect(errorCode(refused)).toBe('RATE_LIMITED');
  });

  it('tells the caller how long to wait, in the header HTTP has for it', async () => {
    const at = new Date('2026-03-10T08:00:00.000Z');
    for (let attempt = 0; attempt < SOS_POLICY.limit; attempt += 1) {
      await openSos(accountOwner.authUserId, at);
    }

    const refused = await openSos(accountOwner.authUserId, at);

    // A client that has to parse a Hebrew sentence to know when to retry will
    // not retry correctly.
    expect(refused.headers?.['Retry-After']).toBe(String(SOS_POLICY.windowSeconds));
  });

  it('limits the actor, not the endpoint', async () => {
    const at = new Date('2026-03-10T08:20:00.000Z');
    for (let attempt = 0; attempt < SOS_POLICY.limit; attempt += 1) {
      await openSos(accountOwner.authUserId, at);
    }
    expect((await openSos(accountOwner.authUserId, at)).status).toBe(429);

    // A colleague in the same organisation, at the same moment, is unaffected.
    // One person's stuck retry loop must not take the emergency line away from
    // everybody else.
    const colleague = await openSos(otherOwner.authUserId, at);
    expect(colleague.status).toBe(201);
  });

  it('lets the caller back in once the window has rolled over', async () => {
    const insideWindow = new Date('2026-03-10T09:00:00.000Z');
    for (let attempt = 0; attempt < SOS_POLICY.limit; attempt += 1) {
      await openSos(accountOwner.authUserId, insideWindow);
    }
    expect((await openSos(accountOwner.authUserId, insideWindow)).status).toBe(429);

    const nextWindow = new Date(insideWindow.getTime() + SOS_POLICY.windowSeconds * 1000);
    expect((await openSos(accountOwner.authUserId, nextWindow)).status).toBe(201);
  });

  it('counts a refused request too, so hammering does not reset the clock', async () => {
    const at = new Date('2026-03-10T10:00:00.000Z');
    for (let attempt = 0; attempt < SOS_POLICY.limit + 5; attempt += 1) {
      await openSos(accountOwner.authUserId, at);
    }

    const rows = await pool.query<{ request_count: number }>(
      `select request_count from public.rate_limit_counters where bucket = $1`,
      [SOS_POLICY.bucket],
    );

    expect(rows.rows[0]?.request_count).toBe(SOS_POLICY.limit + 5);
  });

  it('keeps an actor’s separate allowances separate', async () => {
    const at = new Date('2026-03-10T11:00:00.000Z');
    for (let attempt = 0; attempt < SOS_POLICY.limit; attempt += 1) {
      await openSos(accountOwner.authUserId, at);
    }
    expect((await openSos(accountOwner.authUserId, at)).status).toBe(429);

    // Opening an ordinary ticket draws on a different allowance, and being out
    // of emergencies must not stop somebody reporting a broken light.
    const ticket = await api.post(
      '/tickets',
      { site_id: siteId, title: 'נורה שרופה', priority: 'normal' },
      { as: accountOwner.authUserId, now: at },
    );
    expect(ticket.status).toBe(201);
  });
});

describe('an unlimited endpoint', () => {
  it('writes no counter at all', async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await api.get('/visits', { as: officeStaff.authUserId });
    }

    const rows = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.rate_limit_counters`,
    );

    // The cost of the limit is a write per request, and an ordinary read must
    // not pay it.
    expect(rows.rows[0]?.count).toBe('0');
  });
});

describe('the counter table', () => {
  it('is invisible to a signed-in client', async () => {
    const { rows } = await pool.query<{ relrowsecurity: boolean }>(
      `select relrowsecurity from pg_class where relname = 'rate_limit_counters'`,
    );
    expect(rows[0]?.relrowsecurity).toBe(true);

    const policies = await pool.query<{ count: string }>(
      `select count(*)::text as count from pg_policies
        where schemaname = 'public' and tablename = 'rate_limit_counters'`,
    );
    // RLS on and no policy: nothing but the service role reads or writes it,
    // so a client cannot inspect its allowance or delete its way to a new one.
    expect(policies.rows[0]?.count).toBe('0');
  });
});

describe('maintenance', () => {
  it('removes windows that have closed and keeps the recent ones', async () => {
    const database = pgDatabase(pool);
    const now = new Date('2026-03-12T00:00:00.000Z');

    await pool.query(
      `insert into public.rate_limit_counters (bucket, subject, window_start, request_count)
       values ('sos.create', 'employee:old', $1::timestamptz, 3),
              ('sos.create', 'employee:new', $2::timestamptz, 1)`,
      [
        new Date(now.getTime() - 48 * 3_600_000).toISOString(),
        new Date(now.getTime() - 3_600_000).toISOString(),
      ],
    );

    const summary = await runMaintenance(database, { now });

    expect(summary.rate_limit_windows_removed).toBe(1);
    const left = await pool.query<{ subject: string }>(
      `select subject from public.rate_limit_counters`,
    );
    expect(left.rows.map((row) => row.subject)).toEqual(['employee:new']);
  });

  it('removes idempotency keys that have expired', async () => {
    const database = pgDatabase(pool);
    const now = new Date('2026-03-12T00:00:00.000Z');

    await pool.query(
      `insert into public.idempotency_keys
         (key, actor_type, actor_id, endpoint, request_fingerprint, created_at, expires_at)
       values (gen_random_uuid(), 'employee', $1, 'POST /tickets', 'abc',
               $2::timestamptz, $3::timestamptz)`,
      [
        technician.employeeId,
        new Date(now.getTime() - 72 * 3_600_000).toISOString(),
        new Date(now.getTime() - 48 * 3_600_000).toISOString(),
      ],
    );

    const summary = await runMaintenance(database, { now });

    // Nothing consults a key past its expiry, so the rows are pure growth.
    expect(summary.idempotency_keys_removed).toBe(1);
  });
});

describe('a recorded job run', () => {
  it('records a successful run with its summary', async () => {
    const database = pgDatabase(pool);

    const outcome = await withJobRun(database, { jobName: 'maintenance.prune' }, () =>
      Promise.resolve({ idempotency_keys_removed: 0, rate_limit_windows_removed: 0 }),
    );

    expect(outcome.status).toBe('succeeded');
    const rows = await pool.query<{ status: string; finished_at: Date | null }>(
      `select status, finished_at from public.job_runs where id = $1`,
      [outcome.runId],
    );
    expect(rows.rows[0]?.status).toBe('succeeded');
    expect(rows.rows[0]?.finished_at).not.toBeNull();
  });

  it('records a failure rather than losing it, and keeps it out of the return', async () => {
    const database = pgDatabase(pool);

    const outcome = await withJobRun(database, { jobName: 'maintenance.prune' }, () =>
      Promise.reject(new Error('the provider is down')),
    );

    expect(outcome.status).toBe('failed');
    expect(outcome.result).toBeNull();

    const failures = await pool.query<{ job_name: string; failure_reason: string }>(
      `select job_name, failure_reason from public.ops_failed_job_runs`,
    );
    // The view is the operator's question: what has been failing.
    expect(failures.rows).toHaveLength(1);
    expect(failures.rows[0]?.failure_reason).toContain('the provider is down');
  });

  it('leaves a run that never reported back looking like the failure it is', async () => {
    // A crashed job cannot write its own epitaph. The row it wrote on the way
    // in is what says it started, and never finishing is the signal.
    await pool.query(
      `insert into public.job_runs (job_name, status) values ('notifications.dispatch', 'running')`,
    );

    const failures = await pool.query<{ status: string }>(
      `select status from public.ops_failed_job_runs`,
    );
    expect(failures.rows.map((row) => row.status)).toEqual(['running']);
  });
});
