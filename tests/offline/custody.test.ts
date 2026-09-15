import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import {
  ApiClientError,
  listOfflineReconciliation,
  submitOfflineReconciliation,
} from '@argaman/api-client';
import type { OfflineReconciliationItemInput } from '@argaman/api-client';
import {
  countUnsent,
  decideSignOut,
  disposeOnSessionEnd,
  handOffOtherOwnersWork,
  readUnsentWork,
  toReconciliationItems,
} from '@argaman/offline-core';
import type { LocalStore } from '@argaman/offline-core';

import { createTestApi } from '../helpers/api.ts';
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
import { createOfflineHarness } from '../helpers/offline.ts';
import type { OfflineHarness } from '../helpers/offline.ts';

/**
 * QA finding M5: OFFLINE_SYNC_SPEC.md §7, against the real server.
 *
 * "Technician logs out / is remotely disabled while offline data is unsynced:
 * attempt to sync with the previous session if still valid; if revoked,
 * surface unsynced items to an admin/office-staff queue for manual
 * reconciliation rather than silently discarding technician work."
 *
 * Before the fix every one of these paths wiped the queue: signing out, a
 * revoked session, and a second person signing in on the phone. Each is run
 * here through the functions the app's offline provider calls, with the same
 * engine, router, matrix and PostgreSQL; the store is in memory, as in the
 * rest of the offline suite.
 */

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let technicianA: { employeeId: string; authUserId: string };
let technicianB: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let ticketId: string;
let visitId: string;

let phoneA: OfflineHarness;

const NOW = new Date('2026-09-10T06:00:00.000Z');

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
});

afterAll(async () => {
  await truncateAll(pool);
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);

  ownerAdmin = await createEmployee(pool, 'owner_admin');
  officeStaff = await createEmployee(pool, 'office_staff');
  technicianA = await createEmployee(pool, 'technician', { fullName: 'טכנאי א' });
  technicianB = await createEmployee(pool, 'technician', { fullName: 'טכנאי ב' });

  const customerId = await createCustomer(pool, 'Bakery');
  const siteId = await createSite(pool, customerId, 'Bakery branch');
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
  const planId = await createSitePlan(pool, siteId, ownerAdmin.employeeId);
  visitId = await createVisit(pool, siteId, planId, { scheduledDate: '2026-09-10' });
  await assignVisit(pool, visitId, technicianA.employeeId);
  ticketId = await createTicket(pool, siteId, {
    visitId,
    status: 'assigned_to_visit',
    createdByEmployeeId: officeStaff.employeeId,
  });

  phoneA = createOfflineHarness(api, { as: technicianA.authUserId, now: NOW });
});

/** A's afternoon in a basement: the day cached, two changes and a photo queued, no signal. */
async function workOffline(store: LocalStore, harness: OfflineHarness): Promise<void> {
  await harness.engine.pullWindow(technicianA.employeeId);
  harness.setOnline(false);
  await harness.engine.queueChange({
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
  await harness.engine.queueChange({
    entity: 'visit',
    entityId: visitId,
    operation: { kind: 'visit_status', status: 'in_progress' },
    localBaseVersion: 1,
    clientChangeId: randomUUID(),
  });
  await store.enqueuePhoto({
    id: randomUUID(),
    ticketId,
    localUri: 'file:///data/user/0/argaman/photo.jpg',
    sizeBytes: 120_000,
    mimeType: 'image/jpeg',
    tag: 'after',
    clientChangeId: randomUUID(),
    clientTimestamp: NOW.toISOString(),
  });
}

describe('a session that ends with work still on the phone', () => {
  it('keeps the unsent work sealed, and lets the cache go', async () => {
    await workOffline(phoneA.store, phoneA);
    expect(await phoneA.store.listDays()).not.toHaveLength(0);

    const outcome = await disposeOnSessionEnd(phoneA.store, { discardUnsent: false });

    expect(outcome).toEqual({ disposal: 'sealed', unsent: 3 });
    expect(await phoneA.store.listDays()).toEqual([]);
    expect(await phoneA.store.listChanges()).toHaveLength(2);
    expect(await phoneA.store.listPhotos()).toHaveLength(1);
  });

  it('removes it only when the person explicitly chose to discard it', async () => {
    await workOffline(phoneA.store, phoneA);

    const outcome = await disposeOnSessionEnd(phoneA.store, { discardUnsent: true });

    expect(outcome).toEqual({ disposal: 'wiped', unsent: 3 });
    expect(countUnsent(await readUnsentWork(phoneA.store))).toBe(0);
  });

  it('wipes a phone with nothing unsent, as before', async () => {
    await phoneA.engine.pullWindow(technicianA.employeeId);
    expect(await disposeOnSessionEnd(phoneA.store, { discardUnsent: false })).toEqual({
      disposal: 'wiped',
      unsent: 0,
    });
    expect(await phoneA.store.listDays()).toEqual([]);
  });

  it('asks before signing out only when something would stay behind', () => {
    expect(decideSignOut(0)).toEqual({ kind: 'sign_out' });
    expect(decideSignOut(3)).toEqual({ kind: 'choose', unsent: 3 });
  });

  it('sends the sealed work when the same person signs in again', async () => {
    await workOffline(phoneA.store, phoneA);

    // Remotely disabled while out of coverage: the drain is refused, nothing lost.
    await pool.query(`update public.employees set status = 'disabled' where id = $1`, [
      technicianA.employeeId,
    ]);
    phoneA.setOnline(true);
    expect((await phoneA.engine.drain()).sessionRevoked).toBe(true);
    await disposeOnSessionEnd(phoneA.store, { discardUnsent: false });

    // Reinstated, A signs in on the same phone: their own database, their queue.
    await pool.query(`update public.employees set status = 'active' where id = $1`, [
      technicianA.employeeId,
    ]);
    const report = await phoneA.engine.drain();

    expect(report.applied).toBe(2);
    const { rows } = await pool.query<{ status: string }>(
      `select status::text as status from public.tickets where id = $1`,
      [ticketId],
    );
    expect(rows[0]!.status).toBe('in_progress');
  });
});

describe('somebody else signs in on the phone', () => {
  function registry(initial: string[]) {
    const owners = new Set(initial);
    return {
      owners,
      list: () => Promise.resolve([...owners]),
      forget: (owner: string) => {
        owners.delete(owner);
        return Promise.resolve();
      },
    };
  }

  it('hands the sealed work to the office queue, shows the new person none of it, then removes it', async () => {
    await workOffline(phoneA.store, phoneA);
    await pool.query(`update public.employees set status = 'disabled' where id = $1`, [
      technicianA.employeeId,
    ]);
    await disposeOnSessionEnd(phoneA.store, { discardUnsent: false });

    // B signs in on the handed-back phone. B's store is a different database.
    const phoneB = createOfflineHarness(api, { as: technicianB.authUserId, now: NOW });
    const devices = registry([technicianA.authUserId, technicianB.authUserId]);
    const opened: string[] = [];

    const report = await handOffOtherOwnersWork({
      currentAuthUserId: technicianB.authUserId,
      owners: devices.list,
      open: (owner) => {
        opened.push(owner);
        return Promise.resolve({ store: phoneA.store, close: () => Promise.resolve() });
      },
      submit: async (owner, items) => {
        const receipt = await submitOfflineReconciliation(phoneB.api, {
          original_auth_user_id: owner,
          items,
        });
        // A count, and nothing of A's work.
        expect(Object.keys(receipt).sort()).toEqual(['already_received', 'received']);
      },
      forget: devices.forget,
    });

    expect(report).toEqual({
      handedOver: [{ ownerAuthUserId: technicianA.authUserId, items: 3 }],
      kept: [],
    });
    expect(opened).toEqual([technicianA.authUserId]);
    expect(countUnsent(await readUnsentWork(phoneA.store))).toBe(0);
    expect([...devices.owners]).toEqual([technicianB.authUserId]);
    // B's own store never held a row of A's.
    expect(await phoneB.store.listChanges()).toEqual([]);
    expect(await phoneB.store.listDays()).toEqual([]);

    // The office sees what A did, with whose it was and who handed it over.
    const queue = await listOfflineReconciliation(api.client(officeStaff.authUserId), {
      status: 'pending',
    });
    expect(queue.items).toHaveLength(3);
    expect(new Set(queue.items.map((item) => item.original_employee_name))).toEqual(
      new Set(['טכנאי א']),
    );
    expect(new Set(queue.items.map((item) => item.submitted_by_name))).toEqual(
      new Set(['טכנאי ב']),
    );
    expect(queue.items.map((item) => item.item_kind).sort()).toEqual(['change', 'change', 'photo']);
    const statusChange = queue.items.find((item) => item.entity === 'ticket')!;
    expect(statusChange.payload).toMatchObject({
      operation: { kind: 'ticket_status', status: 'in_progress' },
    });
    // The photo's device path did not leave the phone.
    expect(JSON.stringify(queue.items)).not.toContain('file:///');

    // B cannot read the queue back.
    await expect(listOfflineReconciliation(phoneB.api)).rejects.toMatchObject({ status: 403 });
  });

  it('keeps everything on the phone when the server did not take it, and loses nothing on retry', async () => {
    await workOffline(phoneA.store, phoneA);
    await disposeOnSessionEnd(phoneA.store, { discardUnsent: false });
    const phoneB = createOfflineHarness(api, { as: technicianB.authUserId, now: NOW });
    const devices = registry([technicianA.authUserId]);
    const ports = {
      currentAuthUserId: technicianB.authUserId,
      owners: devices.list,
      open: () => Promise.resolve({ store: phoneA.store, close: () => Promise.resolve() }),
      submit: async (owner: string, items: OfflineReconciliationItemInput[]) => {
        await submitOfflineReconciliation(phoneB.api, { original_auth_user_id: owner, items });
      },
      forget: devices.forget,
    };

    // No network for B yet.
    phoneB.setOnline(false);
    const first = await handOffOtherOwnersWork(ports);
    expect(first.handedOver).toEqual([]);
    expect(first.kept).toHaveLength(1);
    expect(countUnsent(await readUnsentWork(phoneA.store))).toBe(3);
    expect([...devices.owners]).toEqual([technicianA.authUserId]);

    // The submit lands but the app dies before clearing: the retry creates nothing new.
    phoneB.setOnline(true);
    const items = toReconciliationItems(await readUnsentWork(phoneA.store));
    await submitOfflineReconciliation(phoneB.api, {
      original_auth_user_id: technicianA.authUserId,
      items,
    });
    const second = await handOffOtherOwnersWork(ports);
    expect(second.handedOver).toEqual([{ ownerAuthUserId: technicianA.authUserId, items: 3 }]);

    const { rows } = await pool.query<{ n: number }>(
      `select count(*)::int as n from public.offline_reconciliation_items`,
    );
    expect(rows[0]!.n).toBe(3);
  });

  it('never lets a customer session take the work, and keeps it on the phone', async () => {
    await workOffline(phoneA.store, phoneA);
    await disposeOnSessionEnd(phoneA.store, { discardUnsent: false });
    const customerPhone = createOfflineHarness(api, { as: accountOwner.authUserId, now: NOW });
    const devices = registry([technicianA.authUserId]);

    const report = await handOffOtherOwnersWork({
      currentAuthUserId: accountOwner.authUserId,
      owners: devices.list,
      open: () => Promise.resolve({ store: phoneA.store, close: () => Promise.resolve() }),
      submit: async (owner, items) => {
        await submitOfflineReconciliation(customerPhone.api, {
          original_auth_user_id: owner,
          items,
        });
      },
      forget: devices.forget,
    });

    expect(report.handedOver).toEqual([]);
    expect(countUnsent(await readUnsentWork(phoneA.store))).toBe(3);
    await expect(
      submitOfflineReconciliation(customerPhone.api, {
        original_auth_user_id: technicianA.authUserId,
        items: toReconciliationItems(await readUnsentWork(phoneA.store)),
      }),
    ).rejects.toBeInstanceOf(ApiClientError);
  });

  it('skips the person signed in: their own work syncs, it is not handed over', async () => {
    await workOffline(phoneA.store, phoneA);
    const report = await handOffOtherOwnersWork({
      currentAuthUserId: technicianA.authUserId,
      owners: () => Promise.resolve([technicianA.authUserId]),
      open: () => Promise.reject(new Error('must not open the current person’s database')),
      submit: () => Promise.reject(new Error('must not submit')),
      forget: () => Promise.reject(new Error('must not forget')),
    });
    expect(report).toEqual({ handedOver: [], kept: [] });
    expect(countUnsent(await readUnsentWork(phoneA.store))).toBe(3);
  });
});
