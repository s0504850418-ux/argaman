import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { SyncEngine, createMemoryStore } from '@argaman/offline-core';
import type { LocalStore, QueuedChange } from '@argaman/offline-core';

import { createTestApi, expectData } from '../helpers/api.ts';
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
import { ProcessKilled, killableStore } from '../helpers/killable-store.ts';
import { createOfflineHarness } from '../helpers/offline.ts';
import type { FaultRule, NetworkFault, OfflineHarness } from '../helpers/offline.ts';

/**
 * Re-sync without duplicates, when the network is worse than off.
 *
 * `sync-scenarios.test.ts` covers airplane mode: nothing leaves, then
 * everything does. The hard cases are the ones where the device cannot know
 * what happened — the server committed and the answer was lost, the
 * connection stalled, the app was killed between two of its own writes — and
 * these are the ones that produce a duplicate or a lost change when anything
 * is wrong. Each runs the engine the app ships against the real router, the
 * real idempotency table and the real version columns; the faults are
 * injected on the wire (`../helpers/offline.ts`) and in the local store
 * (`../helpers/killable-store.ts`).
 *
 * The property every test here asserts in the end is the same: each change
 * the technician made is in the server's history exactly once, in the order it
 * was made, and nothing is left behind as a false conflict.
 */

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let siteId: string;
let visitId: string;
let ticketId: string;

const NOW = new Date('2026-09-10T06:00:00.000Z');
/** Past the longest backoff (15 minutes plus a quarter), so every item is due again. */
const PAST_ANY_BACKOFF_MS = 20 * 60 * 1000;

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
  technician = await createEmployee(pool, 'technician', { fullName: 'טכנאי' });

  const customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Bakery branch');
  await createCustomerUser(pool, customerId, 'primary_account_owner');
  const planId = await createSitePlan(pool, siteId, ownerAdmin.employeeId);
  visitId = await createVisit(pool, siteId, planId, { scheduledDate: '2026-09-10' });
  await assignVisit(pool, visitId, technician.employeeId);

  ticketId = await newTicket();
});

async function newTicket(): Promise<string> {
  return createTicket(pool, siteId, {
    visitId,
    status: 'assigned_to_visit',
    createdByEmployeeId: officeStaff.employeeId,
  });
}

async function ticketState(id = ticketId): Promise<{ status: string; version: number }> {
  const { rows } = await pool.query<{ status: string; version: number }>(
    `select status::text as status, version from public.tickets where id = $1`,
    [id],
  );
  return rows[0]!;
}

/** Every transition the server recorded for the ticket, oldest first. */
async function history(id = ticketId): Promise<string[]> {
  const { rows } = await pool.query<{ to_status: string }>(
    `select to_status::text as to_status from public.ticket_status_history
      where ticket_id = $1 order by changed_at, id`,
    [id],
  );
  return rows.map((row) => row.to_status);
}

/** Started, then found impossible to finish: two changes to one ticket, made offline. */
async function queueStartThenIncomplete(engine: SyncEngine, id = ticketId): Promise<void> {
  const base = (await ticketState(id)).version;
  await engine.queueChange({
    entity: 'ticket',
    entityId: id,
    operation: {
      kind: 'ticket_status',
      status: 'in_progress',
      incomplete_reason: null,
      note: null,
    },
    localBaseVersion: base,
    clientChangeId: randomUUID(),
  });
  await engine.queueChange({
    entity: 'ticket',
    entityId: id,
    operation: {
      kind: 'ticket_status',
      status: 'incomplete',
      incomplete_reason: 'חסר חלק חילוף',
      note: null,
    },
    // Made on the same screen, before anything was sent: the same base.
    localBaseVersion: base,
    clientChangeId: randomUUID(),
  });
}

function later(harness: OfflineHarness): void {
  harness.setNow(new Date(harness.now().getTime() + PAST_ANY_BACKOFF_MS));
}

/** A fault for the first request matching `path`, and none after it. */
function once(fault: NetworkFault, matches: (path: string) => boolean): FaultRule {
  let fired = false;
  return ({ path }) => {
    if (fired || !matches(path)) return null;
    fired = true;
    return fault;
  };
}

const ticketStatusPath = (path: string) => /^\/tickets\/[^/]+\/status$/.test(path);

describe('the answer is lost after the server committed', () => {
  it('retries under the same key, and the server answers from what it stored: one change, not two', async () => {
    const harness = createOfflineHarness(api, { as: technician.authUserId, now: NOW });
    const before = await ticketState();
    const changeId = randomUUID();
    await harness.engine.queueChange({
      entity: 'ticket',
      entityId: ticketId,
      operation: {
        kind: 'ticket_status',
        status: 'in_progress',
        incomplete_reason: null,
        note: null,
      },
      localBaseVersion: before.version,
      clientChangeId: changeId,
    });

    harness.setFault(once('drop_response', ticketStatusPath));
    const first = await harness.engine.drain();

    // The device saw a network failure and kept the change...
    expect(first).toMatchObject({ applied: 0, alreadyApplied: 0, deferred: 1 });
    expect(await harness.store.listChanges()).toHaveLength(1);
    // ...while the server had already done it.
    expect(await ticketState()).toEqual({ status: 'in_progress', version: before.version + 1 });

    later(harness);
    const second = await harness.engine.drain();

    expect(second).toMatchObject({ applied: 0, alreadyApplied: 1, conflicted: 0 });
    expect(await history()).toEqual(['in_progress']);
    expect(await ticketState()).toEqual({ status: 'in_progress', version: before.version + 1 });
    expect(await harness.store.listChanges()).toEqual([]);

    // The key the queue holds is the one the server recorded, once.
    const { rows } = await pool.query<{ n: number }>(
      `select count(*)::int as n from public.idempotency_keys where key = $1`,
      [changeId],
    );
    expect(rows[0]!.n).toBe(1);
  });

  it('holds the next change to the same ticket back, then sends it against the version the lost answer carried', async () => {
    const harness = createOfflineHarness(api, { as: technician.authUserId, now: NOW });
    await queueStartThenIncomplete(harness.engine);

    harness.setFault(once('drop_response', ticketStatusPath));
    const first = await harness.engine.drain();
    // A transport failure stops the drain: the second change was never tried.
    expect(first).toMatchObject({ applied: 0, deferred: 2 });
    expect(await history()).toEqual(['in_progress']);

    later(harness);
    const second = await harness.engine.drain();

    expect(second).toMatchObject({ alreadyApplied: 1, applied: 1, conflicted: 0 });
    expect(await history()).toEqual(['in_progress', 'incomplete']);
    expect(await harness.store.listConflicts()).toEqual([]);
  });
});

describe('the request never arrives', () => {
  it('leaves the queue as it was, and sends it once the network is back', async () => {
    const harness = createOfflineHarness(api, { as: technician.authUserId, now: NOW });
    await queueStartThenIncomplete(harness.engine);

    harness.setFault(once('drop_request', ticketStatusPath));
    expect(await harness.engine.drain()).toMatchObject({ applied: 0, deferred: 2 });
    expect(await history()).toEqual([]);

    later(harness);
    expect(await harness.engine.drain()).toMatchObject({ applied: 2, alreadyApplied: 0 });
    expect(await history()).toEqual(['in_progress', 'incomplete']);
  });
});

describe('a connection that stalls', () => {
  it('gives up on a request that never answers, and sends it again under the same key', async () => {
    // The deadline the app gives its sync engine, shortened for the test.
    const harness = createOfflineHarness(api, {
      as: technician.authUserId,
      now: NOW,
      timeoutMs: 150,
    });
    await queueStartThenIncomplete(harness.engine);

    harness.setFault(once('hang', ticketStatusPath));
    const first = await harness.engine.drain();

    expect(first).toMatchObject({ applied: 0, deferred: 2 });
    const [stalled] = await harness.store.listChanges();
    expect(stalled?.status).toBe('pending');
    expect(stalled?.lastError).toBe('השרת לא ענה בזמן. בדקו את החיבור לרשת.');
    expect(await history()).toEqual([]);

    later(harness);
    expect(await harness.engine.drain()).toMatchObject({ applied: 2 });
    expect(await history()).toEqual(['in_progress', 'incomplete']);
  });

  it('gives up on an answer that stalls after the server committed, and the retry is recognised', async () => {
    const harness = createOfflineHarness(api, {
      as: technician.authUserId,
      now: NOW,
      timeoutMs: 150,
    });
    await queueStartThenIncomplete(harness.engine);

    harness.setFault(once('hang_after_commit', ticketStatusPath));
    expect(await harness.engine.drain()).toMatchObject({ applied: 0, deferred: 2 });
    expect(await history()).toEqual(['in_progress']);

    later(harness);
    expect(await harness.engine.drain()).toMatchObject({
      alreadyApplied: 1,
      applied: 1,
      conflicted: 0,
    });
    expect(await history()).toEqual(['in_progress', 'incomplete']);
  });
});

describe('a network that comes and goes', () => {
  it('lands every change exactly once and in order, however many attempts it takes', async () => {
    const harness = createOfflineHarness(api, { as: technician.authUserId, now: NOW });
    const template = expectData<{ id: string }>(
      await api.post(
        '/checklist-templates',
        {
          name: 'תחזוקת מקרר',
          items: [
            { key: 'filters', label: 'ניקוי מסננים' },
            { key: 'gas', label: 'בדיקת לחץ גז' },
          ],
        },
        { as: officeStaff.authUserId },
      ),
    ).id;
    const visitBase = await pool.query<{ version: number }>(
      `select version from public.visits where id = $1`,
      [visitId],
    );

    // A morning in and out of coverage: the visit started, a checklist created
    // and then added to — create then update of one entity — and a ticket
    // started and then found impossible to finish.
    harness.setOnline(false);
    await harness.engine.queueChange({
      entity: 'visit',
      entityId: visitId,
      operation: { kind: 'visit_status', status: 'in_progress' },
      localBaseVersion: visitBase.rows[0]!.version,
      clientChangeId: randomUUID(),
    });
    for (const item of ['filters', 'gas']) {
      await harness.engine.queueChange({
        entity: 'checklist',
        entityId: `${visitId}/${template}`,
        operation: {
          kind: 'checklist_results',
          templateId: template,
          results: { [item]: { result: 'pass', note: null } },
          completed: item === 'gas',
        },
        // The row did not exist when either entry was made.
        localBaseVersion: 0,
        clientChangeId: randomUUID(),
      });
    }
    await queueStartThenIncomplete(harness.engine);

    // Every request meets the next fault in the cycle: its answer lost after
    // the commit, never sent, sent and answered, and round again.
    const cycle: (NetworkFault | null)[] = ['drop_response', 'drop_request', null, null];
    let turn = 0;
    harness.setFault(() => cycle[turn++ % cycle.length] ?? null);
    harness.setOnline(true);

    let rounds = 0;
    for (; rounds < 30; rounds += 1) {
      await harness.engine.drain();
      const summary = await harness.engine.pendingSummary();
      if (summary.pendingChanges === 0 && summary.failed === 0) break;
      later(harness);
    }

    expect(await harness.engine.pendingSummary()).toEqual({
      pendingChanges: 0,
      pendingPhotos: 0,
      failed: 0,
      unacknowledgedConflicts: 0,
    });
    // The network really was that bad: answers were lost after commits.
    expect(
      harness.faults.filter((fault) => fault.fault === 'drop_response').length,
    ).toBeGreaterThan(2);

    expect(await history()).toEqual(['in_progress', 'incomplete']);
    const visit = await pool.query<{ status: string; version: number }>(
      `select status::text as status, version from public.visits where id = $1`,
      [visitId],
    );
    expect(visit.rows[0]).toEqual({
      status: 'in_progress',
      version: visitBase.rows[0]!.version + 1,
    });
    const instances = await pool.query<{ results: Record<string, unknown>; version: number }>(
      `select results, version from public.visit_checklist_instances where visit_id = $1`,
      [visitId],
    );
    expect(instances.rows).toHaveLength(1);
    expect(Object.keys(instances.rows[0]!.results).sort()).toEqual(['filters', 'gas']);
    // Created once, updated once.
    expect(instances.rows[0]!.version).toBe(2);
  });
});

describe('the same queue, sent twice', () => {
  async function copyOf(changes: QueuedChange[]): Promise<LocalStore> {
    const store = createMemoryStore();
    for (const change of changes) {
      await store.enqueueChange({
        id: change.id,
        entity: change.entity,
        entityId: change.entityId,
        operation: change.operation,
        localBaseVersion: change.localBaseVersion,
        clientChangeId: change.clientChangeId,
        clientTimestamp: change.clientTimestamp,
      });
    }
    return store;
  }

  it('changes nothing the second time — a copy of the queue restored and sent again', async () => {
    const harness = createOfflineHarness(api, { as: technician.authUserId, now: NOW });
    await queueStartThenIncomplete(harness.engine);
    const snapshot = await harness.store.listChanges();

    expect(await harness.engine.drain()).toMatchObject({ applied: 2 });

    // The same two changes, exactly as they were queued — the state a backup
    // restore or a store that never recorded the success would leave behind.
    const replay = createOfflineHarness(api, {
      as: technician.authUserId,
      now: NOW,
      store: await copyOf(snapshot),
    });
    const report = await replay.engine.drain();

    expect(report).toMatchObject({ applied: 0, alreadyApplied: 2, conflicted: 0, rejected: 0 });
    expect(await history()).toEqual(['in_progress', 'incomplete']);
  });

  it('lands once when two drains race over copies of one queue', async () => {
    const first = createOfflineHarness(api, { as: technician.authUserId, now: NOW });
    await queueStartThenIncomplete(first.engine);
    const second = createOfflineHarness(api, {
      as: technician.authUserId,
      now: NOW,
      store: await copyOf(await first.store.listChanges()),
    });

    await Promise.all([first.engine.drain(), second.engine.drain()]);
    // Whichever lost the race was told the key was in flight, or answered
    // from the stored response; either way the next pass settles it.
    for (const harness of [first, second]) {
      later(harness);
      await harness.engine.drain();
    }

    expect(await history()).toEqual(['in_progress', 'incomplete']);
    for (const harness of [first, second]) {
      expect(await harness.engine.pendingSummary()).toMatchObject({
        pendingChanges: 0,
        failed: 0,
        unacknowledgedConflicts: 0,
      });
    }
  });
});

describe('the app killed mid-sync', () => {
  /** The engine of the next launch, over whatever the dead one left on disk. */
  function relaunch(harness: OfflineHarness, disk: LocalStore): SyncEngine {
    return new SyncEngine({
      store: disk,
      api: harness.api,
      now: () => harness.now(),
      newId: () => randomUUID(),
      random: () => 0,
    });
  }

  it('resumes after dying between the server’s commit and the queue being told', async () => {
    const disk = createMemoryStore();
    const dying = killableStore(disk);
    const harness = createOfflineHarness(api, {
      as: technician.authUserId,
      now: NOW,
      store: dying.store,
    });
    await queueStartThenIncomplete(harness.engine);

    // The first change reached the server; the app died before retiring it.
    dying.killAt('removeChange', { landed: false });
    await expect(harness.engine.drain()).rejects.toBeInstanceOf(ProcessKilled);
    expect(await history()).toEqual(['in_progress']);

    const report = await relaunch(harness, disk).drain();

    expect(report).toMatchObject({ alreadyApplied: 1, applied: 1, conflicted: 0 });
    expect(await history()).toEqual(['in_progress', 'incomplete']);
  });

  it('resumes after dying between retiring one change and moving the next onto its version', async () => {
    const disk = createMemoryStore();
    const dying = killableStore(disk);
    const harness = createOfflineHarness(api, {
      as: technician.authUserId,
      now: NOW,
      store: dying.store,
    });
    await queueStartThenIncomplete(harness.engine);

    // The first change landed and left the queue, and the app died at once.
    dying.killAt('removeChange', { landed: true });
    await expect(harness.engine.drain()).rejects.toBeInstanceOf(ProcessKilled);

    const report = await relaunch(harness, disk).drain();

    // The second change was made on top of the first. Sending it against the
    // version before the first would be a conflict with the technician's own
    // work — a failed item for something nobody else touched.
    expect(report).toMatchObject({ applied: 1, conflicted: 0 });
    expect(await history()).toEqual(['in_progress', 'incomplete']);
    expect(await disk.listConflicts()).toEqual([]);
  });

  it('lands every change exactly once wherever the kill falls, before or after any write', async () => {
    // How many store writes one clean drain of this queue makes.
    const probe = killableStore(createMemoryStore());
    const probeHarness = createOfflineHarness(api, {
      as: technician.authUserId,
      now: NOW,
      store: probe.store,
    });
    const probeTicket = await newTicket();
    await queueStartThenIncomplete(probeHarness.engine, probeTicket);
    const queued = probe.writes.length;
    await probeHarness.engine.drain();
    const drainWrites = probe.writes.length - queued;
    expect(drainWrites).toBeGreaterThan(3);

    for (let nth = 1; nth <= drainWrites; nth += 1) {
      for (const landed of [false, true]) {
        const label = `kill ${landed ? 'after' : 'before'} write ${String(nth)}`;
        const id = await newTicket();
        const disk = createMemoryStore();
        const dying = killableStore(disk);
        const harness = createOfflineHarness(api, {
          as: technician.authUserId,
          now: NOW,
          store: dying.store,
        });
        await queueStartThenIncomplete(harness.engine, id);

        dying.killAtWrite({ nth, landed });
        await expect(harness.engine.drain(), label).rejects.toBeInstanceOf(ProcessKilled);

        const next = relaunch(harness, disk);
        await next.drain();

        expect(await history(id), label).toEqual(['in_progress', 'incomplete']);
        expect(await next.pendingSummary(), label).toEqual({
          pendingChanges: 0,
          pendingPhotos: 0,
          failed: 0,
          unacknowledgedConflicts: 0,
        });
      }
    }
  });
});
