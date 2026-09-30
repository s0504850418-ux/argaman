import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import {
  countUnsent,
  dropChange,
  keepChange,
  readUnsentWork,
  toReconciliationItems,
} from '@argaman/offline-core';
import type { QueuedOperation } from '@argaman/offline-core';
import type { ChecklistItemResult } from '@argaman/shared-types';

import { createTestApi, expectData } from '../helpers/api.ts';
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
 * OFFLINE_SYNC_SPEC.md §5, as the spec states it, against the real server.
 *
 *   "Default resolution strategy once a version conflict is detected:
 *    field-level merge where safe, with two hard exceptions that always
 *    require explicit handling rather than automatic merging:"
 *     - status transitions never silently overwrite — surfaced to the
 *       technician;
 *     - financial/approval-adjacent records are never resolved automatically.
 *   "All conflicts are logged (not just resolved silently)."
 *
 * What is offline-mutable (§1) decides which rule applies: a ticket's status
 * and a visit's status are status transitions — the hard exception, surfaced;
 * a checklist is a set of independent items — field-level merge where safe.
 * Nothing financial is queued offline at all (§1 puts overage requests out of
 * offline scope). §7 adds the case the merge exists for: two technicians on
 * one visit, both editing, "conflict resolution (§5) applies per field".
 *
 * And §8: a surfaced conflict waits for the person, with retry controls —
 * which must then actually work.
 */

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let partner: { employeeId: string; authUserId: string };
let visitId: string;
let ticketId: string;
let templateId: string;
let harness: OfflineHarness;

const NOW = new Date('2026-09-10T06:00:00.000Z');

interface Entry {
  result: ChecklistItemResult;
  note: string | null;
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
  technician = await createEmployee(pool, 'technician', { fullName: 'טכנאי' });
  partner = await createEmployee(pool, 'technician', { fullName: 'טכנאי שותף' });

  const customerId = await createCustomer(pool, 'Bakery');
  const siteId = await createSite(pool, customerId, 'Bakery branch');
  const planId = await createSitePlan(pool, siteId, ownerAdmin.employeeId);
  visitId = await createVisit(pool, siteId, planId, { scheduledDate: '2026-09-10' });
  await assignVisit(pool, visitId, technician.employeeId);
  await assignVisit(pool, visitId, partner.employeeId, 'assisting');
  ticketId = await createTicket(pool, siteId, {
    visitId,
    status: 'assigned_to_visit',
    createdByEmployeeId: officeStaff.employeeId,
  });

  templateId = expectData<{ id: string }>(
    await api.post(
      '/checklist-templates',
      {
        name: 'תחזוקת מקרר',
        items: [
          { key: 'filters', label: 'ניקוי מסננים' },
          { key: 'gas', label: 'בדיקת לחץ גז' },
          { key: 'drain', label: 'ניקוז' },
        ],
      },
      { as: officeStaff.authUserId },
    ),
  ).id;

  harness = createOfflineHarness(api, { as: technician.authUserId, now: NOW });
});

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

async function checklist(): Promise<{ results: Record<string, Entry>; version: number } | null> {
  const { rows } = await pool.query<{ results: Record<string, Entry>; version: number }>(
    `select results, version from public.visit_checklist_instances where visit_id = $1`,
    [visitId],
  );
  return rows[0] ?? null;
}

/** Someone online writes checklist items straight to the server. */
async function writeOnline(
  as: string,
  results: Record<string, Entry>,
  expectedVersion: number | null,
): Promise<void> {
  expectData(
    await api.post(
      `/visits/${visitId}/checklists`,
      { template_id: templateId, results, expected_version: expectedVersion },
      { as },
    ),
  );
}

/** The technician, offline, changes items as the phone shows them. */
async function queueChecklistOffline(
  results: Record<string, Entry>,
  input: { base: number; baseResults?: Record<string, Entry | null> },
): Promise<void> {
  const operation: QueuedOperation = {
    kind: 'checklist_results',
    templateId,
    results,
    completed: false,
    ...(input.baseResults === undefined ? {} : { baseResults: input.baseResults }),
  };
  await harness.engine.queueChange({
    entity: 'checklist',
    entityId: `${visitId}/${templateId}`,
    operation,
    localBaseVersion: input.base,
    clientChangeId: randomUUID(),
  });
}

async function ticketStatus(): Promise<string> {
  const { rows } = await pool.query<{ status: string }>(
    `select status::text as status from public.tickets where id = $1`,
    [ticketId],
  );
  return rows[0]!.status;
}

const pass = (note: string | null = null): Entry => ({ result: 'pass', note });
const fail = (note: string | null = null): Entry => ({ result: 'fail', note });

// ---------------------------------------------------------------------------
// the hard exception: status transitions
// ---------------------------------------------------------------------------

describe('a status changed elsewhere while the technician was offline (§5, hard exception)', () => {
  it('surfaces a visit started offline that the office cancelled, and logs it', async () => {
    harness.setOnline(false);
    await harness.engine.queueChange({
      entity: 'visit',
      entityId: visitId,
      operation: { kind: 'visit_status', status: 'in_progress' },
      localBaseVersion: 1,
      clientChangeId: randomUUID(),
    });

    expectData(
      await api.patch(
        `/visits/${visitId}/status`,
        { status: 'cancelled' },
        { as: officeStaff.authUserId },
      ),
    );

    harness.setOnline(true);
    const report = await harness.engine.drain();

    expect(report).toMatchObject({ conflicted: 1, applied: 0 });
    const { rows } = await pool.query<{ status: string }>(
      `select status::text as status from public.visits where id = $1`,
      [visitId],
    );
    expect(rows[0]!.status).toBe('cancelled');

    const [conflict] = await harness.store.listConflicts();
    expect(conflict?.serverState).toMatchObject({ status: 'cancelled' });
    expect(harness.logs).toContainEqual(
      expect.objectContaining({ event: 'sync.conflict', entity: 'visit', entity_id: visitId }),
    );
  });
});

// ---------------------------------------------------------------------------
// the default: field-level merge where safe
// ---------------------------------------------------------------------------

describe('a checklist changed by two people (§5 field-level merge, §7 two technicians)', () => {
  it('merges an item nobody else touched, on top of the other writer’s, with no conflict', async () => {
    await writeOnline(technician.authUserId, { filters: pass() }, null);
    // The phone loaded version 1, then lost the signal and checked the gas.
    harness.setOnline(false);
    await queueChecklistOffline({ gas: pass('לחץ תקין') }, { base: 1, baseResults: { gas: null } });

    // Meanwhile the partner, online, checked the drain.
    await writeOnline(partner.authUserId, { drain: fail('סתום') }, 1);

    harness.setOnline(true);
    const report = await harness.engine.drain();

    expect(report).toMatchObject({ applied: 1, conflicted: 0, rejected: 0 });
    // Result and note per item; since round 2c the server also signs each
    // entry (marked_by/marked_at), which the merge ignores by design.
    const merged = await checklist();
    expect(merged?.version).toBe(3);
    expect(merged?.results['filters']).toMatchObject(pass());
    expect(merged?.results['gas']).toMatchObject(pass('לחץ תקין'));
    expect(merged?.results['drain']).toMatchObject(fail('סתום'));
    expect(await harness.store.listConflicts()).toEqual([]);
    // Resolved, and logged all the same.
    expect(harness.logs).toContainEqual(
      expect.objectContaining({ event: 'sync.merged', entity: 'checklist' }),
    );
  });

  it('surfaces an item both of them changed, and keeps what the server holds', async () => {
    await writeOnline(technician.authUserId, { filters: pass() }, null);
    harness.setOnline(false);
    await queueChecklistOffline({ filters: fail() }, { base: 1, baseResults: { filters: pass() } });

    await writeOnline(partner.authUserId, { filters: { result: 'not_applicable', note: null } }, 1);

    harness.setOnline(true);
    const report = await harness.engine.drain();

    expect(report).toMatchObject({ applied: 0, conflicted: 1 });
    expect((await checklist())?.results['filters']).toMatchObject({
      result: 'not_applicable',
      note: null,
    });
    expect((await harness.engine.pendingSummary()).unacknowledgedConflicts).toBe(1);
  });

  it('treats a changed note as a change to the item', async () => {
    await writeOnline(technician.authUserId, { filters: pass() }, null);
    harness.setOnline(false);
    await queueChecklistOffline(
      { filters: pass('הוחלף') },
      { base: 1, baseResults: { filters: pass() } },
    );
    await writeOnline(partner.authUserId, { filters: pass('נוקה בלבד') }, 1);

    harness.setOnline(true);
    expect(await harness.engine.drain()).toMatchObject({ applied: 0, conflicted: 1 });
    expect((await checklist())?.results['filters']).toMatchObject(pass('נוקה בלבד'));
  });

  it('surfaces a change queued without its base rather than guessing', async () => {
    // A queue entry written before the phone kept bases: no evidence that the
    // item was untouched, so it is not merged.
    await writeOnline(technician.authUserId, { filters: pass() }, null);
    harness.setOnline(false);
    await queueChecklistOffline({ gas: pass() }, { base: 1 });
    await writeOnline(partner.authUserId, { drain: pass() }, 1);

    harness.setOnline(true);
    expect(await harness.engine.drain()).toMatchObject({ applied: 0, conflicted: 1 });
    expect(Object.keys((await checklist())!.results).sort()).toEqual(['drain', 'filters']);
  });

  it('merges a run of entries in order, each on top of the last', async () => {
    await writeOnline(technician.authUserId, { filters: pass() }, null);
    harness.setOnline(false);
    await queueChecklistOffline({ gas: pass() }, { base: 1, baseResults: { gas: null } });
    // The second entry changes the item the first one set, as the phone showed it.
    await queueChecklistOffline({ gas: fail() }, { base: 1, baseResults: { gas: pass() } });
    await writeOnline(partner.authUserId, { drain: pass() }, 1);

    harness.setOnline(true);
    expect(await harness.engine.drain()).toMatchObject({ applied: 2, conflicted: 0 });
    const state = await checklist();
    expect(state?.version).toBe(4);
    expect(state?.results['filters']).toMatchObject(pass());
    expect(state?.results['gas']).toMatchObject(fail());
    expect(state?.results['drain']).toMatchObject(pass());
  });
});

// ---------------------------------------------------------------------------
// the person decides
// ---------------------------------------------------------------------------

describe('what the technician decides about a surfaced conflict (§5, §8)', () => {
  async function conflictOnCancelledTicket(): Promise<string> {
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
    expectData(
      await api.patch(
        `/tickets/${ticketId}/status`,
        { status: 'cancelled' },
        { as: officeStaff.authUserId },
      ),
    );
    harness.setOnline(true);
    expect(await harness.engine.drain()).toMatchObject({ conflicted: 1 });
    return (await harness.store.listChanges())[0]!.id;
  }

  it('keeping the change sends it against what the server now holds, and the server judges it', async () => {
    const changeId = await conflictOnCancelledTicket();

    await keepChange(harness.store, changeId);
    const report = await harness.engine.drain();

    // Not the same conflict again: the technician has seen the cancellation,
    // and the question now is whether their change is legal from there. It is
    // not — a cancelled ticket does not restart — and the server says so.
    expect(report).toMatchObject({ conflicted: 0, rejected: 1 });
    expect(await ticketStatus()).toBe('cancelled');
    const [change] = await harness.store.listChanges();
    expect(change?.status).toBe('failed');
    expect(change?.lastError).not.toBeNull();
    // The conflict was seen and decided on; it no longer asks for attention.
    expect((await harness.engine.pendingSummary()).unacknowledgedConflicts).toBe(0);
  });

  it('keeping a checklist entry both changed writes the technician’s value, on their say-so', async () => {
    await writeOnline(technician.authUserId, { filters: pass() }, null);
    harness.setOnline(false);
    await queueChecklistOffline({ filters: fail() }, { base: 1, baseResults: { filters: pass() } });
    await writeOnline(partner.authUserId, { filters: { result: 'not_applicable', note: null } }, 1);
    harness.setOnline(true);
    expect(await harness.engine.drain()).toMatchObject({ conflicted: 1 });

    await keepChange(harness.store, (await harness.store.listChanges())[0]!.id);
    expect(await harness.engine.drain()).toMatchObject({ applied: 1, conflicted: 0 });

    expect((await checklist())?.results['filters']).toMatchObject(fail());
    expect(await harness.engine.pendingSummary()).toEqual({
      pendingChanges: 0,
      pendingPhotos: 0,
      failed: 0,
      unacknowledgedConflicts: 0,
    });
  });

  it('dropping the change settles its conflict: nothing waits, and nothing goes to the office', async () => {
    const changeId = await conflictOnCancelledTicket();

    await dropChange(harness.store, changeId);

    expect(await harness.engine.pendingSummary()).toEqual({
      pendingChanges: 0,
      pendingPhotos: 0,
      failed: 0,
      unacknowledgedConflicts: 0,
    });
    // The technician chose to drop it; it is not "unsent work" to hand over.
    const unsent = await readUnsentWork(harness.store);
    expect(countUnsent(unsent)).toBe(0);
    expect(toReconciliationItems(unsent)).toEqual([]);
    // The log keeps it (§5): the conflict record is acknowledged, not erased.
    expect(await harness.store.listConflicts()).toEqual([
      expect.objectContaining({ entityId: ticketId, acknowledged: true }),
    ]);
  });

  it('retrying a refusal that was not a conflict sends it unchanged', async () => {
    // assigned_to_visit straight to done: illegal, nothing changed elsewhere.
    await harness.engine.queueChange({
      entity: 'ticket',
      entityId: ticketId,
      operation: { kind: 'ticket_status', status: 'done', incomplete_reason: null, note: null },
      localBaseVersion: 1,
      clientChangeId: randomUUID(),
    });
    expect(await harness.engine.drain()).toMatchObject({ rejected: 1 });
    const [refused] = await harness.store.listChanges();

    await keepChange(harness.store, refused!.id);
    const [again] = await harness.store.listChanges();

    expect(again).toMatchObject({
      status: 'pending',
      localBaseVersion: 1,
      attempts: 0,
      nextAttemptAt: null,
      lastError: null,
    });
  });
});
