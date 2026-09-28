import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { RATE_LIMIT_POLICIES, runMaintenance } from '@argaman/server-core';

import { createTestApi, errorCode, pgDatabase } from '../helpers/api.ts';
import type { ApiCall, TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  addAfterPhoto,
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
 * The two sensitive endpoints this API owns: opening an emergency call, and
 * taking files away. (The third, signing in, belongs to Supabase Auth and is
 * pinned in `tests/unit/auth-session-config.test.ts`.)
 *
 * For each: the limit is reached and refused with 429, `RATE_LIMITED` and a
 * `Retry-After`; the window rolling over lets the caller back; one person's
 * allowance is theirs alone. For the emergency call, two more properties that
 * decide whether the limit can ever stand between a customer and help: a
 * replayed request — the same call resent by a phone on a failing network —
 * is answered from the stored response and never counted, and a request the
 * schema refuses is not counted either.
 */

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let siteEmployee: { customerUserId: string; authUserId: string };

let siteId: string;

const SOS = RATE_LIMIT_POLICIES['POST /sos']!;
const DOWNLOAD = RATE_LIMIT_POLICIES['GET /tickets/:id/attachments/:attachmentId/url']!;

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
  const planId = await createSitePlan(pool, siteId, ownerAdmin.employeeId);
  const visitId = await createVisit(pool, siteId, planId);
  await assignVisit(pool, visitId, technician.employeeId);

  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
  siteEmployee = await createCustomerUser(pool, customerId, 'site_employee', {
    siteIds: [siteId],
  });
});

async function openSos(
  as: string,
  at: Date,
  options: { key?: string; body?: unknown } = {},
): Promise<ApiCall> {
  return api.post('/sos', options.body ?? { site_id: siteId, description: 'דליפה מהמקרר' }, {
    as,
    now: at,
    idempotencyKey: options.key ?? randomUUID(),
  });
}

async function countFor(bucket: string): Promise<number> {
  const { rows } = await pool.query<{ total: string | null }>(
    `select sum(request_count)::text as total from public.rate_limit_counters where bucket = $1`,
    [bucket],
  );
  return Number(rows[0]?.total ?? 0);
}

async function openCalls(): Promise<number> {
  const { rows } = await pool.query<{ count: string }>(
    `select count(*)::text as count from public.sos_requests`,
  );
  return Number(rows[0]?.count ?? 0);
}

function envelope(call: ApiCall) {
  return call.body as {
    success: boolean;
    error?: { code: string; message: string };
    meta?: { request_id?: string; replayed?: boolean };
  };
}

describe('opening an emergency call', () => {
  it('serves the allowance, then refuses with 429, RATE_LIMITED, Retry-After and the office', async () => {
    // Ten minutes into the hour: fifty minutes of window are left.
    const at = new Date('2026-09-28T08:10:00.000Z');

    for (let attempt = 0; attempt < SOS.limit; attempt += 1) {
      expect((await openSos(accountOwner.authUserId, at)).status).toBe(201);
    }
    const refused = await openSos(accountOwner.authUserId, at);

    expect(refused.status).toBe(429);
    expect(errorCode(refused)).toBe('RATE_LIMITED');
    expect(refused.headers?.['Retry-After']).toBe(String(50 * 60));
    const body = envelope(refused);
    expect(body.success).toBe(false);
    expect(body.meta?.request_id).toEqual(expect.any(String));
    // What to do instead of waiting, and never which limit was hit.
    expect(body.error?.message).toContain('50 דקות');
    expect(body.error?.message).toContain('התקשרו למשרד');
    expect(body.error?.message).not.toMatch(/sos\.create|10/);
    // A refusal creates nothing.
    expect(await openCalls()).toBe(SOS.limit);
  });

  it('lets the same person back in when the window rolls over', async () => {
    const at = new Date('2026-09-28T09:59:00.000Z');
    for (let attempt = 0; attempt < SOS.limit; attempt += 1) {
      await openSos(accountOwner.authUserId, at);
    }
    const refused = await openSos(accountOwner.authUserId, at);
    expect(refused.status).toBe(429);
    expect(refused.headers?.['Retry-After']).toBe('60');

    const nextHour = new Date('2026-09-28T10:00:00.000Z');
    expect((await openSos(accountOwner.authUserId, nextHour)).status).toBe(201);
  });

  it('is per person: a colleague at the same site, and the office, are unaffected', async () => {
    const at = new Date('2026-09-28T11:05:00.000Z');
    for (let attempt = 0; attempt < SOS.limit; attempt += 1) {
      await openSos(accountOwner.authUserId, at);
    }
    expect((await openSos(accountOwner.authUserId, at)).status).toBe(429);

    // The same site, the same minute: their first call is served.
    expect((await openSos(siteEmployee.authUserId, at)).status).toBe(201);
    // And the office opening one on the customer's behalf after a phone call.
    expect((await openSos(officeStaff.authUserId, at)).status).toBe(201);
  });

  it('does not count a replay: one call resent fifteen times spends one request', async () => {
    const at = new Date('2026-09-28T12:05:00.000Z');
    const key = randomUUID();

    const first = await openSos(accountOwner.authUserId, at, { key });
    expect(first.status).toBe(201);
    for (let resend = 0; resend < 15; resend += 1) {
      const replay = await openSos(accountOwner.authUserId, at, { key });
      expect(replay.status).toBe(201);
      expect(envelope(replay).meta?.replayed).toBe(true);
    }

    expect(await countFor(SOS.bucket)).toBe(1);
    expect(await openCalls()).toBe(1);
    // The rest of the allowance is intact: nine more genuine calls are served.
    for (let attempt = 1; attempt < SOS.limit; attempt += 1) {
      expect((await openSos(accountOwner.authUserId, at)).status).toBe(201);
    }
    expect((await openSos(accountOwner.authUserId, at)).status).toBe(429);
  });

  it('answers a replay from the stored response even when the allowance is spent', async () => {
    const at = new Date('2026-09-28T13:05:00.000Z');
    const firstKey = randomUUID();
    await openSos(accountOwner.authUserId, at, { key: firstKey });
    for (let attempt = 1; attempt < SOS.limit; attempt += 1) {
      await openSos(accountOwner.authUserId, at);
    }
    expect((await openSos(accountOwner.authUserId, at)).status).toBe(429);

    // The phone that never saw the answer to its first call asks again.
    const replay = await openSos(accountOwner.authUserId, at, { key: firstKey });

    expect(replay.status).toBe(201);
    expect(envelope(replay).meta?.replayed).toBe(true);
  });

  it('never lets malformed requests use up a person’s first real call', async () => {
    const at = new Date('2026-09-28T14:05:00.000Z');
    for (let attempt = 0; attempt < SOS.limit * 2; attempt += 1) {
      const malformed = await openSos(accountOwner.authUserId, at, {
        body: { site_id: siteId, description: '' },
      });
      expect(malformed.status).toBe(422);
    }
    expect(await countFor(SOS.bucket)).toBe(0);

    expect((await openSos(accountOwner.authUserId, at)).status).toBe(201);
  });
});

describe('taking files away', () => {
  it('is the only bulk-download surface, and it is limited per person', async () => {
    const ticketId = await createTicket(pool, siteId, {
      createdByCustomerUserId: accountOwner.customerUserId,
    });
    const attachmentId = await addAfterPhoto(pool, ticketId, technician.employeeId);
    const path = `/tickets/${ticketId}/attachments/${attachmentId}/url`;
    const at = new Date('2026-09-28T15:30:00.000Z');

    for (let attempt = 0; attempt < DOWNLOAD.limit; attempt += 1) {
      const served = await api.get(path, { as: accountOwner.authUserId, now: at });
      if (served.status !== 200) throw new Error(`request ${String(attempt + 1)} was refused`);
    }
    const refused = await api.get(path, { as: accountOwner.authUserId, now: at });

    expect(refused.status).toBe(429);
    expect(errorCode(refused)).toBe('RATE_LIMITED');
    expect(refused.headers?.['Retry-After']).toBe(String(30 * 60));
    // A refused request signs nothing.
    expect(api.storage.downloads).toHaveLength(DOWNLOAD.limit);

    // Somebody else's allowance is their own.
    expect((await api.get(path, { as: siteEmployee.authUserId, now: at })).status).toBe(200);
    // And the next window serves the same person again.
    const nextHour = new Date('2026-09-28T16:00:00.000Z');
    expect((await api.get(path, { as: accountOwner.authUserId, now: nextHour })).status).toBe(200);
  }, 180_000);
});

describe('the counters these limits write', () => {
  it('are pruned by the maintenance job once their window has closed', async () => {
    const at = new Date('2026-09-28T08:10:00.000Z');
    await openSos(accountOwner.authUserId, at);
    const ticketId = await createTicket(pool, siteId, {
      createdByCustomerUserId: accountOwner.customerUserId,
    });
    const attachmentId = await addAfterPhoto(pool, ticketId, technician.employeeId);
    await api.get(`/tickets/${ticketId}/attachments/${attachmentId}/url`, {
      as: accountOwner.authUserId,
      now: at,
    });
    expect(await countFor(SOS.bucket)).toBe(1);
    expect(await countFor(DOWNLOAD.bucket)).toBe(1);

    // The same day: nothing to prune yet.
    const sameDay = await runMaintenance(pgDatabase(pool), {
      now: new Date('2026-09-28T20:00:00.000Z'),
    });
    expect(sameDay.rate_limit_windows_removed).toBe(0);

    // Three days on, both windows are long closed.
    const later = await runMaintenance(pgDatabase(pool), {
      now: new Date('2026-10-01T08:10:00.000Z'),
    });
    expect(later.rate_limit_windows_removed).toBe(2);
    expect(await countFor(SOS.bucket)).toBe(0);
    expect(await countFor(DOWNLOAD.bucket)).toBe(0);
  });
});
