import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { SyncEngine } from '@argaman/offline-core';
import type { PhotoUploader } from '@argaman/offline-core';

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
import { createOfflineHarness } from '../helpers/offline.ts';
import type { OfflineHarness } from '../helpers/offline.ts';

/**
 * The scenarios OFFLINE_SYNC_SPEC.md §9 names, run against the real server.
 *
 * The engine here is the one the technician app ships, talking to the same
 * router, the same permission matrix, the same state machines and the same
 * PostgreSQL. Only two things are stand-ins, and both are stated on the
 * harness: the local store is in memory rather than SQLCipher, and
 * connectivity is a switch — which is the only way to write "airplane mode
 * mid-workflow" as a test at all.
 */

let pool: Pool;
let api: TestApi;
let harness: OfflineHarness;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let siteId: string;
let visitId: string;
let ticketId: string;

const NOW = new Date('2026-09-10T06:00:00.000Z');

async function ticketState(): Promise<{ status: string; version: number }> {
  const { rows } = await pool.query<{ status: string; version: number }>(
    `select status::text as status, version from public.tickets where id = $1`,
    [ticketId],
  );
  return rows[0]!;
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

  const customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Bakery branch');
  await createCustomerUser(pool, customerId, 'primary_account_owner');
  const planId = await createSitePlan(pool, siteId, ownerAdmin.employeeId);
  visitId = await createVisit(pool, siteId, planId, { scheduledDate: '2026-09-10' });
  await assignVisit(pool, visitId, technician.employeeId);

  ticketId = await createTicket(pool, siteId, {
    visitId,
    status: 'assigned_to_visit',
    createdByEmployeeId: officeStaff.employeeId,
  });

  harness = createOfflineHarness(api, { as: technician.authUserId, now: NOW });
});

/**
 * §1 lists marking a preventive-maintenance checklist item among the things a
 * technician does with no signal, and §2 names `visit_checklist_instances` as a
 * syncable entity. These are that entity, through the same engine.
 */
describe('a checklist filled in with no signal', () => {
  async function template(): Promise<string> {
    const created = expectData<{ id: string }>(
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
    );
    return created.id;
  }

  async function instanceState(): Promise<{ results: Record<string, unknown>; version: number }> {
    const { rows } = await pool.query<{ results: Record<string, unknown>; version: number }>(
      `select results, version from public.visit_checklist_instances where visit_id = $1`,
      [visitId],
    );
    return rows[0]!;
  }

  it('creates the instance on the first send, with no version to speak of', async () => {
    const templateId = await template();
    harness.setOnline(false);

    await harness.engine.queueChange({
      entity: 'checklist',
      // The row does not exist yet, so its identity is the pair the table is
      // unique on rather than an id nobody has issued.
      entityId: `${visitId}/${templateId}`,
      operation: {
        kind: 'checklist_results',
        templateId,
        results: { filters: { result: 'pass', note: null } },
        completed: false,
      },
      localBaseVersion: 0,
      clientChangeId: randomUUID(),
    });

    expect((await harness.engine.drain()).applied).toBe(0);

    harness.setOnline(true);
    harness.setNow(new Date(NOW.getTime() + 60_000));
    const report = await harness.engine.drain();

    expect(report.applied).toBe(1);
    expect(Object.keys((await instanceState()).results)).toEqual(['filters']);
  });

  it('sends two entries in order and rebases the second onto the first', async () => {
    const templateId = await template();
    harness.setOnline(false);

    for (const item of ['filters', 'gas']) {
      await harness.engine.queueChange({
        entity: 'checklist',
        entityId: `${visitId}/${templateId}`,
        operation: {
          kind: 'checklist_results',
          templateId,
          results: { [item]: { result: 'pass', note: null } },
          completed: item === 'gas',
        },
        localBaseVersion: 0,
        clientChangeId: randomUUID(),
      });
    }

    harness.setOnline(true);
    const report = await harness.engine.drain();

    // The second was made on top of the first, so it goes out against the
    // version the first produced rather than conflicting with the device.
    expect(report.applied).toBe(2);
    const state = await instanceState();
    expect(Object.keys(state.results).sort()).toEqual(['filters', 'gas']);
    expect(state.version).toBe(2);
  });

  it('replays a change the server already applied without adding a second', async () => {
    const templateId = await template();
    const clientChangeId = randomUUID();

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await harness.engine.queueChange({
        entity: 'checklist',
        entityId: `${visitId}/${templateId}`,
        operation: {
          kind: 'checklist_results',
          templateId,
          results: { filters: { result: 'pass', note: null } },
          completed: false,
        },
        localBaseVersion: 0,
        clientChangeId,
      });
      await harness.engine.drain();
    }

    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.visit_checklist_instances where visit_id = $1`,
      [visitId],
    );
    expect(Number(rows[0]!.count)).toBe(1);
    expect((await instanceState()).version).toBe(1);
  });
});

describe('airplane mode mid-workflow', () => {
  it('queues the work offline and applies it in order when the signal returns', async () => {
    const before = await ticketState();

    harness.setOnline(false);

    // The technician starts the job with no signal. Nothing reaches the server.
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
      clientChangeId: randomUUID(),
    });

    const offlineAttempt = await harness.engine.drain();
    expect(offlineAttempt.applied).toBe(0);
    expect(offlineAttempt.deferred).toBeGreaterThan(0);
    expect((await ticketState()).status).toBe('assigned_to_visit');

    // Back in coverage. The backoff from the failed attempt has to be waited
    // out, which is the policy working rather than getting in the way.
    harness.setOnline(true);
    harness.setNow(new Date(NOW.getTime() + 60_000));

    const report = await harness.engine.drain();

    expect(report.applied).toBe(1);
    expect((await ticketState()).status).toBe('in_progress');
    expect((await harness.engine.pendingSummary()).pendingChanges).toBe(0);
  });

  it('applies two changes to one ticket in the order they were made', async () => {
    const before = await ticketState();
    harness.setOnline(false);

    // Started, then found to be impossible to finish. Both recorded offline,
    // the second against the version the first will produce.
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
      clientChangeId: randomUUID(),
    });
    await harness.engine.queueChange({
      entity: 'ticket',
      entityId: ticketId,
      operation: {
        kind: 'ticket_status',
        status: 'incomplete',
        incomplete_reason: 'חסר חלק חילוף',
        note: null,
      },
      localBaseVersion: before.version,
      clientChangeId: randomUUID(),
    });

    harness.setOnline(true);
    const report = await harness.engine.drain();

    expect(report.applied).toBe(2);
    expect(report.conflicted).toBe(0);

    const after = await ticketState();
    expect(after.status).toBe('incomplete');

    // Both transitions are in the history, in order — the second was rebased
    // onto the version the first produced rather than conflicting with it.
    const { rows } = await pool.query<{ to_status: string }>(
      `select to_status::text as to_status from public.ticket_status_history
        where ticket_id = $1 order by changed_at, id`,
      [ticketId],
    );
    expect(rows.map((row) => row.to_status)).toEqual(['in_progress', 'incomplete']);
  });
});

describe('conflicting online and offline edits', () => {
  it('surfaces the conflict with the office instead of forcing the change through', async () => {
    const before = await ticketState();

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
      localBaseVersion: before.version,
      clientChangeId: randomUUID(),
    });

    // Meanwhile, the office cancels it.
    await api.patch(
      `/tickets/${ticketId}/status`,
      { status: 'cancelled' },
      { as: officeStaff.authUserId },
    );

    harness.setOnline(true);
    const report = await harness.engine.drain();

    expect(report.conflicted).toBe(1);
    expect(report.applied).toBe(0);
    // The office's decision stands; the technician's change was not forced on
    // top of it.
    expect((await ticketState()).status).toBe('cancelled');

    // And it is not lost either — it is a visible failed item with a reason,
    // and a logged conflict carrying what the server actually held.
    const summary = await harness.engine.pendingSummary();
    expect(summary.failed).toBe(1);
    expect(summary.unacknowledgedConflicts).toBe(1);

    const conflicts = await harness.store.listConflicts();
    expect((conflicts[0]?.serverState as { status: string }).status).toBe('cancelled');
  });

  it('holds back later changes to the same ticket but not to anything else', async () => {
    const otherTicket = await createTicket(pool, siteId, {
      visitId,
      status: 'assigned_to_visit',
      title: 'קריאה שנייה',
      createdByEmployeeId: officeStaff.employeeId,
    });
    const before = await ticketState();

    harness.setOnline(false);
    for (const status of ['in_progress', 'incomplete'] as const) {
      await harness.engine.queueChange({
        entity: 'ticket',
        entityId: ticketId,
        operation: {
          kind: 'ticket_status',
          status,
          incomplete_reason: status === 'incomplete' ? 'סיבה' : null,
          note: null,
        },
        localBaseVersion: before.version,
        clientChangeId: randomUUID(),
      });
    }
    await harness.engine.queueChange({
      entity: 'ticket',
      entityId: otherTicket,
      operation: {
        kind: 'ticket_status',
        status: 'in_progress',
        incomplete_reason: null,
        note: null,
      },
      localBaseVersion: 1,
      clientChangeId: randomUUID(),
    });

    await api.patch(
      `/tickets/${ticketId}/status`,
      { status: 'cancelled' },
      { as: officeStaff.authUserId },
    );

    harness.setOnline(true);
    const report = await harness.engine.drain();

    expect(report.conflicted).toBe(1);
    // The unrelated ticket went through: one stuck job does not strand the day.
    expect(report.applied).toBe(1);

    const { rows } = await pool.query<{ status: string }>(
      `select status::text as status from public.tickets where id = $1`,
      [otherTicket],
    );
    expect(rows[0]?.status).toBe('in_progress');
  });

  it('never lets a device clock decide who won', async () => {
    const before = await ticketState();

    harness.setOnline(false);
    // A device an hour into the future. Section 3 keeps client_timestamp for
    // display only, and this proves it changes nothing.
    harness.setNow(new Date(NOW.getTime() + 3_600_000));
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
      clientChangeId: randomUUID(),
    });

    await api.patch(
      `/tickets/${ticketId}/status`,
      { status: 'cancelled' },
      { as: officeStaff.authUserId },
    );

    harness.setOnline(true);
    const report = await harness.engine.drain();

    // The later timestamp did not win. The version did.
    expect(report.conflicted).toBe(1);
    expect((await ticketState()).status).toBe('cancelled');
  });
});

describe('a refusal that is not a conflict', () => {
  it('keeps an illegal transition visible with the reason, rather than dropping it', async () => {
    const before = await ticketState();

    // assigned_to_visit straight to done is not a transition the machine has,
    // and nothing changed behind the technician's back.
    await harness.engine.queueChange({
      entity: 'ticket',
      entityId: ticketId,
      operation: { kind: 'ticket_status', status: 'done', incomplete_reason: null, note: null },
      localBaseVersion: before.version,
      clientChangeId: randomUUID(),
    });

    const report = await harness.engine.drain();

    expect(report.rejected).toBe(1);
    const changes = await harness.store.listChanges();
    expect(changes).toHaveLength(1);
    expect(changes[0]?.status).toBe('failed');
    expect(changes[0]?.lastError).not.toBeNull();
  });
});

describe('force-quit mid-sync', () => {
  it('resumes from where it stopped, with no change sent twice', async () => {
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

    // The change reaches the server, and the app dies before the queue entry is
    // retired. Simulated by sending it by hand with the same key the queue
    // holds, which is exactly what the engine would have sent.
    await api.patch(
      `/tickets/${ticketId}/status`,
      {
        // Byte for byte what the engine sends. The idempotency record stores a
        // fingerprint of the body, so a near-miss here would be rejected as a
        // reused key rather than replayed — which is the mechanism working,
        // but not the scenario under test.
        status: 'in_progress',
        incomplete_reason: null,
        note: null,
        expected_version: before.version,
        client_change_id: changeId,
      },
      { as: technician.authUserId, idempotencyKey: changeId },
    );

    // Next launch: a brand new engine over the store that survived.
    const resumed = new SyncEngine({
      store: harness.store,
      api: harness.api,
      now: () => harness.now(),
      newId: () => randomUUID(),
      random: () => 0,
    });

    const report = await resumed.drain();

    // Recognised as already applied rather than run a second time.
    expect(report.alreadyApplied).toBe(1);
    expect(report.applied).toBe(0);
    expect((await resumed.pendingSummary()).pendingChanges).toBe(0);

    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.ticket_status_history
        where ticket_id = $1 and to_status = 'in_progress'`,
      [ticketId],
    );
    expect(Number(rows[0]!.count)).toBe(1);
  });
});

describe('photo upload failure and retry', () => {
  it('retries the photo without creating a second attachment record', async () => {
    await api.patch(
      `/tickets/${ticketId}/status`,
      { status: 'in_progress' },
      { as: technician.authUserId },
    );

    await harness.engine.queuePhoto({
      ticketId,
      localUri: 'file:///tmp/after.jpg',
      sizeBytes: 120_000,
      mimeType: 'image/jpeg',
      tag: 'after',
      clientChangeId: randomUUID(),
    });

    let attempt = 0;
    const flakyUpload: PhotoUploader = (input) => {
      attempt += 1;
      if (attempt === 1) return Promise.reject(new Error('connection reset'));

      // Stands in for the client's PUT to the signed upload URL, which this
      // harness never performs for real — confirm now reads the object back
      // and checks its magic bytes, so a "successful" simulated upload has
      // to actually leave real bytes behind.
      api.storage.objects.set(
        `ticket-attachments/${input.uploadPath}`,
        new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]),
      );
      return Promise.resolve();
    };

    const first = await harness.engine.uploadPhotos(flakyUpload);
    expect(first.uploaded).toBe(0);
    expect(first.deferred).toBe(1);

    // The record exists already, which is what lets the ticket be closed while
    // the image is still on the device.
    const listed = expectData<{ items: { upload_status: string }[] }>(
      await api.get(`/tickets/${ticketId}/attachments`, { as: technician.authUserId }),
    );
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]?.upload_status).toBe('pending');

    harness.setNow(new Date(NOW.getTime() + 60_000));
    const second = await harness.engine.uploadPhotos(flakyUpload);

    expect(second.uploaded).toBe(1);
    const after = expectData<{ items: { upload_status: string }[] }>(
      await api.get(`/tickets/${ticketId}/attachments`, { as: technician.authUserId }),
    );
    // Still one record, now confirmed. A retry that registered a second
    // attachment would leave the ticket with a phantom photo.
    expect(after.items).toHaveLength(1);
    expect(after.items[0]?.upload_status).toBe('uploaded');
  });

  it('lets a status change sync while a photo is still waiting', async () => {
    const before = await ticketState();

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
      clientChangeId: randomUUID(),
    });
    await harness.engine.queuePhoto({
      ticketId,
      localUri: 'file:///tmp/after.jpg',
      sizeBytes: 120_000,
      mimeType: 'image/jpeg',
      tag: 'after',
      clientChangeId: randomUUID(),
    });

    const report = await harness.engine.drain();

    expect(report.applied).toBe(1);
    const summary = await harness.engine.pendingSummary();
    expect(summary.pendingChanges).toBe(0);
    // The distinction section 6 asks the interface to show.
    expect(summary.pendingPhotos).toBe(1);
  });
});

describe('a session revoked while work is queued', () => {
  it('keeps the work and asks for a sign-in, rather than discarding it', async () => {
    const before = await ticketState();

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
      localBaseVersion: before.version,
      clientChangeId: randomUUID(),
    });

    // The office disables the account while the technician is out of coverage.
    await pool.query(`update public.employees set status = 'disabled' where id = $1`, [
      technician.employeeId,
    ]);

    harness.setOnline(true);
    const report = await harness.engine.drain();

    expect(report.sessionRevoked).toBe(true);
    expect(report.applied).toBe(0);

    // Nothing was thrown away. The item is still pending, with an explanation.
    const changes = await harness.store.listChanges();
    expect(changes).toHaveLength(1);
    expect(changes[0]?.status).toBe('pending');
    expect(changes[0]?.lastError).toContain('להתחבר');

    // And it still goes through once access is restored, unchanged.
    await pool.query(`update public.employees set status = 'active' where id = $1`, [
      technician.employeeId,
    ]);
    const afterReinstatement = await harness.engine.drain();
    expect(afterReinstatement.applied).toBe(1);
    expect((await ticketState()).status).toBe('in_progress');
  });

  it('wipes the cache on logout, leaving nothing behind on the device', async () => {
    await harness.engine.pullWindow(technician.employeeId);
    expect(await harness.store.listDays()).not.toHaveLength(0);

    await harness.engine.wipe();

    expect(await harness.store.listDays()).toEqual([]);
    expect(await harness.store.listChanges()).toEqual([]);
  });
});

describe('the rolling window', () => {
  it('caches today and the next two days, and nothing further', async () => {
    const result = await harness.engine.pullWindow(technician.employeeId);

    expect(result.days).toBe(3);
    const days = await harness.store.listDays();
    expect(days.map((day) => day.date)).toEqual(['2026-09-10', '2026-09-11', '2026-09-12']);
  });

  it('pulls after the queue drains, never before', async () => {
    const before = await ticketState();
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
      clientChangeId: randomUUID(),
    });

    await harness.engine.drain();
    await harness.engine.pullWindow(technician.employeeId);

    // The refreshed cache holds the change that was made offline, because it
    // was sent before the pull rather than overwritten by it.
    const today = await harness.store.getDay('2026-09-10');
    const payload = today?.payload as { visits: { tickets: { status: string }[] }[] };
    expect(payload.visits[0]?.tickets[0]?.status).toBe('in_progress');
  });

  it('keeps a day whose work has not synced, whatever its age', async () => {
    const before = await ticketState();
    await harness.engine.queueChange({
      entity: 'ticket',
      entityId: ticketId,
      operation: { kind: 'ticket_status', status: 'done', incomplete_reason: null, note: null },
      localBaseVersion: before.version,
      clientChangeId: randomUUID(),
    });
    await harness.engine.drain(); // rejected: illegal transition, so it stays

    await harness.engine.pullWindow(technician.employeeId);
    harness.setNow(new Date(NOW.getTime() + 10 * 24 * 3_600_000));

    expect(await harness.engine.purgeExpiredDays()).toBe(0);
    // Purging the context of a failed item would leave the technician with an
    // error and nothing to attach it to.
    expect(await harness.store.listDays()).toHaveLength(3);
  });

  it('measures the 48 hours from midnight in Jerusalem, not from UTC midnight (low finding 7)', async () => {
    await harness.engine.pullWindow(technician.employeeId);

    // 2026-09-10 ends at 2026-09-10T21:00Z in Jerusalem (summer time, UTC+3),
    // so its 48 hours are up at 2026-09-12T21:00Z. Half an hour before: kept.
    harness.setNow(new Date('2026-09-12T20:30:00.000Z'));
    expect(await harness.engine.purgeExpiredDays()).toBe(0);

    // Half an hour after — and still before UTC midnight plus 48 hours, where
    // the old rule would have kept it until 2026-09-12T23:59:59Z.
    harness.setNow(new Date('2026-09-12T21:30:00.000Z'));
    expect(await harness.engine.purgeExpiredDays()).toBe(1);
    expect((await harness.store.listDays()).map((day) => day.date)).toEqual([
      '2026-09-11',
      '2026-09-12',
    ]);
  });

  it('purges a day 48 hours after it has passed, once it is confirmed synced', async () => {
    await harness.engine.pullWindow(technician.employeeId);

    // Two days later plus a margin: only the first cached day has both passed
    // and aged out.
    harness.setNow(new Date(Date.parse('2026-09-13T02:00:00.000Z')));
    const purged = await harness.engine.purgeExpiredDays();

    expect(purged).toBe(1);
    expect((await harness.store.listDays()).map((day) => day.date)).toEqual([
      '2026-09-11',
      '2026-09-12',
    ]);
  });
});
