import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { ApiCall, TestApi } from '../helpers/api.ts';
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
 * The four answers OFFLINE_SYNC_SPEC.md section 4 requires of the server.
 *
 * A sync engine sends a queued change with its `client_change_id` as the
 * idempotency key and its `local_base_version` as the expected version, and
 * has to be able to tell four outcomes apart:
 *
 *   applied         — the change went through;
 *   already_applied — a replay of one that already did;
 *   conflict        — the server moved on, with its current state attached;
 *   rejected        — illegal transition, surfaced and never silently dropped.
 *
 * Getting any two of them confused is how offline work quietly disappears.
 */

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let siteId: string;
let visitId: string;
let ticketId: string;

function meta(call: ApiCall): { request_id: string; replayed?: boolean } {
  return (call.body as { meta: { request_id: string; replayed?: boolean } }).meta;
}

function conflictState(call: ApiCall): { status: string; version: number } {
  return (call.body as { error: { current: { status: string; version: number } } }).error.current;
}

async function ticketVersion(): Promise<number> {
  const { rows } = await pool.query<{ version: number }>(
    `select version from public.tickets where id = $1`,
    [ticketId],
  );
  return rows[0]!.version;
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
  await createCustomerUser(pool, customerId, 'primary_account_owner');
  const planId = await createSitePlan(pool, siteId, ownerAdmin.employeeId);
  visitId = await createVisit(pool, siteId, planId);
  await assignVisit(pool, visitId, technician.employeeId);

  ticketId = await createTicket(pool, siteId, {
    visitId,
    status: 'assigned_to_visit',
    createdByEmployeeId: officeStaff.employeeId,
  });
});

describe('applied', () => {
  it('accepts a change whose base version matches, and moves the version on', async () => {
    const before = await ticketVersion();

    const response = await api.patch(
      `/tickets/${ticketId}/status`,
      { status: 'in_progress', expected_version: before },
      { as: technician.authUserId },
    );

    expect(response.status).toBe(200);
    const ticket = expectData<{ status: string; version: number }>(response);
    expect(ticket.status).toBe('in_progress');
    expect(ticket.version).toBeGreaterThan(before);
    expect(meta(response).replayed).toBeUndefined();
  });
});

describe('already_applied', () => {
  it('replays the first response and says so, so the queue entry can be retired', async () => {
    const key = '11111111-2222-4333-8444-555555555555';
    const base = await ticketVersion();
    const body = { status: 'in_progress', expected_version: base, client_change_id: key };

    const first = await api.patch(`/tickets/${ticketId}/status`, body, {
      as: technician.authUserId,
      idempotencyKey: key,
    });
    const second = await api.patch(`/tickets/${ticketId}/status`, body, {
      as: technician.authUserId,
      idempotencyKey: key,
    });

    expect(second.status).toBe(first.status);
    expect(expectData<{ version: number }>(second).version).toBe(
      expectData<{ version: number }>(first).version,
    );

    // The distinction the spec asks for: the change is on the server either
    // way, but only one of these two calls actually did anything.
    expect(meta(first).replayed).toBeUndefined();
    expect(meta(second).replayed).toBe(true);

    // And the operation genuinely ran once.
    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.ticket_status_history
        where ticket_id = $1 and to_status = 'in_progress'`,
      [ticketId],
    );
    expect(Number(rows[0]!.count)).toBe(1);
  });
});

describe('conflict', () => {
  it('refuses a stale base version and attaches what the server now holds', async () => {
    const staleVersion = await ticketVersion();

    // The office moves the ticket while the technician is offline.
    await api.patch(
      `/tickets/${ticketId}/status`,
      { status: 'cancelled' },
      { as: officeStaff.authUserId },
    );

    const response = await api.patch(
      `/tickets/${ticketId}/status`,
      { status: 'in_progress', expected_version: staleVersion },
      { as: technician.authUserId },
    );

    expect(errorCode(response)).toBe('VERSION_CONFLICT');
    const current = conflictState(response);
    expect(current.status).toBe('cancelled');
    expect(current.version).toBeGreaterThan(staleVersion);
  });

  it('reports a conflict rather than an illegal transition when the server moved on', async () => {
    /*
     * Section 5's hard exception. The office cancelled the ticket while the
     * technician was offline; their queued "done" is not a transition they got
     * wrong, it is a collision with something that happened without them.
     * Calling it an illegal transition would tell them their own work was
     * invalid, which is untrue and sends them looking in the wrong place.
     */
    const staleVersion = await ticketVersion();

    // The office cancels it while the technician has no signal.
    const cancelled = await api.patch(
      `/tickets/${ticketId}/status`,
      { status: 'cancelled' },
      { as: officeStaff.authUserId },
    );
    expect(cancelled.status).toBe(200);

    // Their queued change, made against the version they last saw. Judged as a
    // transition alone this is cancelled -> done, which is illegal; judged in
    // the order the spec requires it is a conflict, and the message they get
    // is about the office rather than about their own work.
    const response = await api.patch(
      `/tickets/${ticketId}/status`,
      { status: 'done', expected_version: staleVersion },
      { as: technician.authUserId },
    );

    expect(errorCode(response)).toBe('VERSION_CONFLICT');
    expect(errorCode(response)).not.toBe('INVALID_STATUS_TRANSITION');
    expect(conflictState(response).status).toBe('cancelled');
  });

  it('conflicts on a visit too, with its current state attached', async () => {
    const { rows } = await pool.query<{ version: number }>(
      `select version from public.visits where id = $1`,
      [visitId],
    );
    const staleVersion = rows[0]!.version;

    await api.post(
      `/visits/${visitId}/cancel`,
      { reason: 'הלקוח ביטל' },
      { as: officeStaff.authUserId },
    );

    const response = await api.patch(
      `/visits/${visitId}/status`,
      { status: 'in_progress', expected_version: staleVersion },
      { as: technician.authUserId },
    );

    expect(errorCode(response)).toBe('VERSION_CONFLICT');
    expect(conflictState(response).status).toBe('cancelled');
  });
});

describe('rejected', () => {
  it('reports an illegal transition as illegal when the version is current', async () => {
    // Nothing happened behind the technician's back: the ticket is exactly
    // where they left it, and the move itself is not allowed.
    const response = await api.patch(
      `/tickets/${ticketId}/status`,
      { status: 'done', expected_version: await ticketVersion() },
      { as: technician.authUserId },
    );

    expect(errorCode(response)).toBe('INVALID_STATUS_TRANSITION');
    // Not a conflict, so there is nothing to show the technician about the
    // server's state — the state is the one they already have.
    expect((response.body as { error: { current?: unknown } }).error.current).toBeUndefined();
  });

  it('refuses to close a ticket with no photo, offline or not', async () => {
    await api.patch(
      `/tickets/${ticketId}/status`,
      { status: 'in_progress' },
      { as: technician.authUserId },
    );

    const response = await api.patch(
      `/tickets/${ticketId}/status`,
      { status: 'done', expected_version: await ticketVersion() },
      { as: technician.authUserId },
    );

    expect(errorCode(response)).toBe('TICKET_PHOTO_REQUIRED');
  });
});

describe('what a change made offline is allowed to carry', () => {
  it('ignores the absence of a base version, for a change made online', async () => {
    // An online edit has just read the record, so it has nothing to compare
    // against and does not need to.
    const response = await api.patch(
      `/tickets/${ticketId}/status`,
      { status: 'in_progress' },
      { as: technician.authUserId },
    );
    expect(response.status).toBe(200);
  });

  it('never lets a client timestamp decide anything', async () => {
    const base = await ticketVersion();

    // A device clock hours in the future changes nothing: section 3 keeps
    // client_timestamp for display only, and the request shape has nowhere to
    // put one.
    const response = await api.patch(
      `/tickets/${ticketId}/status`,
      { status: 'in_progress', expected_version: base, client_timestamp: '2099-01-01T00:00:00Z' },
      { as: technician.authUserId },
    );

    expect(response.status).toBe(200);
    const { rows } = await pool.query<{ changed_at: Date }>(
      `select changed_at from public.ticket_status_history
        where ticket_id = $1 order by changed_at desc limit 1`,
      [ticketId],
    );
    expect(rows[0]!.changed_at.getUTCFullYear()).toBeLessThan(2099);
  });
});
