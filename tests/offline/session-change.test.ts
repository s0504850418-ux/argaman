import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import {
  SyncEngine,
  countUnsent,
  disposeOnSessionEnd,
  readUnsentWork,
} from '@argaman/offline-core';

import { createTestApi } from '../helpers/api.ts';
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
import { createOfflineHarness } from '../helpers/offline.ts';
import type { OfflineHarness } from '../helpers/offline.ts';

/**
 * DECISIONS.md §22 and §23, OFFLINE_SYNC_SPEC.md §7: the session ends while a
 * technician's work is still queued.
 *
 *   * **Revoked or disabled** — sealed, not wiped: the cached days leave, the
 *     unsent work stays in that person's database and resumes when they are
 *     back (§23; `custody.test.ts` covers the hand-over to the office).
 *   * **Somebody else signs in** — nothing of the first person's reaches the
 *     server under the second person's name. (That the second person is never
 *     shown the first one's rows is the store's job, per person and bound to
 *     its owner: `packages/mobile-core/src/offline-database.test.ts`; the
 *     hand-over to the office is `custody.test.ts`.)
 *
 * The second half has a case the store alone cannot close: a sync pass that
 * started as A is still running when the phone's session becomes B's. The
 * app's API client reads the current token on every request — which is right
 * for a screen, and wrong for a drain that belongs to A's queue: before the
 * engine's client was bound to the queue's owner (`withTokenGuard`), the
 * rest of A's queue landed under B's name (the unguarded drain, run on
 * 2026-09-27, recorded changes by A, B, B).
 */

let pool: Pool;
let api: TestApi;

let officeStaff: { employeeId: string; authUserId: string };
let technicianA: { employeeId: string; authUserId: string };
let technicianB: { employeeId: string; authUserId: string };
let tickets: string[];

const NOW = new Date('2026-09-10T06:00:00.000Z');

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
  technicianA = await createEmployee(pool, 'technician', { fullName: 'טכנאי א' });
  technicianB = await createEmployee(pool, 'technician', { fullName: 'טכנאי ב' });

  const customerId = await createCustomer(pool, 'Bakery');
  const siteId = await createSite(pool, customerId, 'Bakery branch');
  const planId = await createSitePlan(pool, siteId, ownerAdmin.employeeId);
  const visitId = await createVisit(pool, siteId, planId, { scheduledDate: '2026-09-10' });
  // Both on the visit: B is allowed to change these tickets, which is what
  // makes a change sent under B's name land rather than bounce.
  await assignVisit(pool, visitId, technicianA.employeeId);
  await assignVisit(pool, visitId, technicianB.employeeId, 'assisting');

  tickets = [];
  for (let index = 0; index < 3; index += 1) {
    tickets.push(
      await createTicket(pool, siteId, {
        visitId,
        status: 'assigned_to_visit',
        title: `קריאה ${String(index + 1)}`,
        createdByEmployeeId: officeStaff.employeeId,
      }),
    );
  }
});

/** A's morning: each ticket started, with no signal. */
async function queueMorning(engine: SyncEngine): Promise<void> {
  for (const ticketId of tickets) {
    await engine.queueChange({
      entity: 'ticket',
      entityId: ticketId,
      operation: {
        kind: 'ticket_status',
        status: 'in_progress',
        incomplete_reason: null,
        note: null,
      },
      localBaseVersion: 1,
      clientChangeId: randomUUID(),
    });
  }
}

/** Who the server recorded as having made each change. */
async function changedBy(): Promise<string[]> {
  const { rows } = await pool.query<{ employee_id: string }>(
    `select changed_by_employee_id as employee_id from public.ticket_status_history
      where ticket_id = any($1::uuid[]) order by changed_at, id`,
    [tickets],
  );
  return rows.map((row) => row.employee_id);
}

/** A's engine, over A's store, with the client the app gives it. */
function engineBoundTo(harness: OfflineHarness, ownerAuthUserId: string): SyncEngine {
  return new SyncEngine({
    store: harness.store,
    api: harness.api.withTokenGuard((token) => token === ownerAuthUserId),
    now: () => harness.now(),
    newId: () => randomUUID(),
    random: () => 0,
  });
}

describe('the phone’s session becomes somebody else’s in the middle of a sync', () => {
  it('sends nothing of A’s under B’s name, and keeps the rest of A’s queue sealed', async () => {
    const phone = createOfflineHarness(api, { as: technicianA.authUserId, now: NOW });
    await queueMorning(phone.engine);

    // A signs out and B signs in while A's first change is on the wire.
    let switched = false;
    phone.setFault(() => {
      if (!switched) {
        switched = true;
        phone.setActor(technicianB.authUserId);
      }
      return null;
    });

    const report = await engineBoundTo(phone, technicianA.authUserId).drain();

    // A's first change went out as A. Nothing after it went out as B.
    expect(await changedBy()).toEqual([technicianA.employeeId]);
    expect(report).toMatchObject({ applied: 1, sessionRevoked: true });
    // The other two are still A's, waiting in A's database.
    expect(countUnsent(await readUnsentWork(phone.store))).toBe(2);
  });
});

describe('a session revoked while work is queued (§23: sealed, not wiped)', () => {
  it('stops at the refusal, seals the work, and sends it when the same person is back', async () => {
    const phone = createOfflineHarness(api, { as: technicianA.authUserId, now: NOW });
    await phone.engine.pullWindow(technicianA.employeeId);
    await queueMorning(phone.engine);

    // The token is revoked while the first change is on the wire (sign-out
    // everywhere from the office, or the refresh token pulled): that change
    // left with a valid token, the next ones have none.
    let revoked = false;
    phone.setFault(() => {
      if (!revoked) {
        revoked = true;
        phone.setActor(null);
      }
      return null;
    });
    const report = await engineBoundTo(phone, technicianA.authUserId).drain();

    expect(report).toMatchObject({ applied: 1, sessionRevoked: true });
    expect(await changedBy()).toEqual([technicianA.employeeId]);

    // The session ends: the customers' data goes, the work stays.
    const disposal = await disposeOnSessionEnd(phone.store, { discardUnsent: false });
    expect(disposal).toEqual({ disposal: 'sealed', unsent: 2 });
    expect(await phone.store.listDays()).toEqual([]);
    const sealed = await phone.store.listChanges();
    expect(sealed.map((change) => change.entityId)).toEqual(tickets.slice(1));
    expect(sealed.every((change) => change.status === 'pending')).toBe(true);

    // A signs in again: the same database, a new session, the queue resumes.
    phone.setFault(null);
    phone.setActor(technicianA.authUserId);
    const resumed = await engineBoundTo(phone, technicianA.authUserId).drain();

    expect(resumed).toMatchObject({ applied: 2, sessionRevoked: false });
    expect(await changedBy()).toEqual([
      technicianA.employeeId,
      technicianA.employeeId,
      technicianA.employeeId,
    ]);
  });
});
