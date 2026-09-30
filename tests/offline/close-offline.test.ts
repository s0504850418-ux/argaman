import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { runSyncPass } from '@argaman/offline-core';
import type { PhotoUploader, SyncEngine } from '@argaman/offline-core';
import { TICKET_ATTACHMENTS_BUCKET } from '@argaman/shared-types';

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
import type { FaultRule, OfflineHarness } from '../helpers/offline.ts';

/**
 * OFFLINE_SYNC_SPEC.md §9, "airplane mode mid-workflow", carried to the end of
 * the job: started, photographed and closed with no signal, then back in
 * coverage — "verify correct final state".
 *
 * The final state is `done`, which STATE_MACHINES.md §1 allows only with an
 * "after" photo. §1 of the sync spec says the rule "must still be enforceable
 * locally", and it is: the ticket screen counts a queued photo. The server
 * counts the attachment record — not the bytes (the database trigger says so
 * in as many words) — so the record has to exist on the server before the
 * `done` does. §6 keeps the bytes off the status path; it does not keep the
 * record off it.
 *
 * Every pass here is `runSyncPass`, the sequence the app's sync runs, against
 * the real router and the real database with its completion-photo trigger.
 */

let pool: Pool;
let api: TestApi;

let technician: { employeeId: string; authUserId: string };
let ticketId: string;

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
  api.storage.objects.clear();

  const ownerAdmin = await createEmployee(pool, 'owner_admin');
  const officeStaff = await createEmployee(pool, 'office_staff');
  technician = await createEmployee(pool, 'technician', { fullName: 'טכנאי' });

  const customerId = await createCustomer(pool, 'Bakery');
  const siteId = await createSite(pool, customerId, 'Bakery branch');
  const planId = await createSitePlan(pool, siteId, ownerAdmin.employeeId);
  const visitId = await createVisit(pool, siteId, planId, { scheduledDate: '2026-09-10' });
  await assignVisit(pool, visitId, technician.employeeId);
  ticketId = await createTicket(pool, siteId, {
    visitId,
    status: 'assigned_to_visit',
    createdByEmployeeId: officeStaff.employeeId,
  });
});

const upload: PhotoUploader = (input) => {
  api.storage.objects.set(
    `${TICKET_ATTACHMENTS_BUCKET}/${input.uploadPath}`,
    new Uint8Array([0xff, 0xd8, 0xff]),
  );
  return Promise.resolve();
};

async function ticketState(): Promise<{ status: string; version: number }> {
  const { rows } = await pool.query<{ status: string; version: number }>(
    `select status::text as status, version from public.tickets where id = $1`,
    [ticketId],
  );
  return rows[0]!;
}

async function history(): Promise<string[]> {
  const { rows } = await pool.query<{ to_status: string }>(
    `select to_status::text as to_status from public.ticket_status_history
      where ticket_id = $1 order by changed_at, id`,
    [ticketId],
  );
  return rows.map((row) => row.to_status);
}

/** The job, start to finish, in a basement: started, photographed, closed. */
async function workTheJobOffline(harness: OfflineHarness): Promise<void> {
  const engine: SyncEngine = harness.engine;
  const base = (await ticketState()).version;
  harness.setOnline(false);

  await engine.queueChange({
    entity: 'ticket',
    entityId: ticketId,
    operation: {
      kind: 'ticket_status',
      status: 'in_progress',
      incomplete_reason: null,
      note: null,
    },
    localBaseVersion: base,
    clientChangeId: randomUUID(),
  });
  await engine.queuePhoto({
    ticketId,
    localUri: 'file:///data/user/0/argaman/cache/after.jpg',
    sizeBytes: 3,
    mimeType: 'image/jpeg',
    tag: 'after',
    clientChangeId: randomUUID(),
  });
  await engine.queueChange({
    entity: 'ticket',
    entityId: ticketId,
    operation: { kind: 'ticket_status', status: 'done', incomplete_reason: null, note: null },
    localBaseVersion: base,
    clientChangeId: randomUUID(),
  });
}

describe('a job closed with no signal', () => {
  it('reaches done on the server in one pass once the signal returns, with its photo', async () => {
    const harness = createOfflineHarness(api, { as: technician.authUserId, now: NOW });
    await workTheJobOffline(harness);

    harness.setOnline(true);
    const pass = await runSyncPass(harness.engine, upload);

    expect(pass.changes).toMatchObject({ applied: 2, rejected: 0, conflicted: 0 });
    expect(pass.photos).toEqual({ uploaded: 1, failed: 0, deferred: 0 });
    expect(await history()).toEqual(['in_progress', 'done']);
    expect(await harness.engine.pendingSummary()).toEqual({
      pendingChanges: 0,
      pendingPhotos: 0,
      failed: 0,
      unacknowledgedConflicts: 0,
    });

    const stored = expectData<{ items: { upload_status: string; tag: string }[] }>(
      await api.get(`/tickets/${ticketId}/attachments`, { as: technician.authUserId }),
    ).items;
    expect(stored).toEqual([expect.objectContaining({ tag: 'after', upload_status: 'uploaded' })]);
  });

  it('reaches done on a closing note alone — no photo — through the queue (round 2d item 1.4)', async () => {
    const harness = createOfflineHarness(api, { as: technician.authUserId, now: NOW });
    const base = (await ticketState()).version;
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
      localBaseVersion: base,
      clientChangeId: randomUUID(),
    });
    // The field closure the owner widened the rule for: a written summary,
    // no photograph. The note rides the queued ticket_status action itself.
    await harness.engine.queueChange({
      entity: 'ticket',
      entityId: ticketId,
      operation: {
        kind: 'ticket_status',
        status: 'done',
        incomplete_reason: null,
        note: 'הוחלף מנוע המאוורר; פועל תקין',
      },
      localBaseVersion: base,
      clientChangeId: randomUUID(),
    });

    harness.setOnline(true);
    const pass = await runSyncPass(harness.engine, upload);

    expect(pass.changes).toMatchObject({ applied: 2, rejected: 0, conflicted: 0 });
    expect(await history()).toEqual(['in_progress', 'done']);
    expect(await harness.engine.pendingSummary()).toEqual({
      pendingChanges: 0,
      pendingPhotos: 0,
      failed: 0,
      unacknowledgedConflicts: 0,
    });

    // The note is the closing transition's own history row — the evidence the
    // database trigger accepted — and no attachment record exists at all.
    const noteRow = await pool.query<{ note: string | null }>(
      `select note from public.ticket_status_history where ticket_id = $1 and to_status = 'done'`,
      [ticketId],
    );
    expect(noteRow.rows).toEqual([{ note: 'הוחלף מנוע המאוורר; פועל תקין' }]);
    const attachments = expectData<{ items: unknown[] }>(
      await api.get(`/tickets/${ticketId}/attachments`, { as: technician.authUserId }),
    ).items;
    expect(attachments).toEqual([]);
  });

  it('waits, rather than having the close refused, when the photo’s record does not get through', async () => {
    const harness = createOfflineHarness(api, { as: technician.authUserId, now: NOW });
    await workTheJobOffline(harness);

    // One dropped request: the photo's record, on the way out.
    let dropped = false;
    const dropTheRecord: FaultRule = ({ method, path }) => {
      if (dropped || method !== 'POST' || !/^\/tickets\/[^/]+\/attachments$/.test(path)) {
        return null;
      }
      dropped = true;
      return 'drop_request';
    };
    harness.setFault(dropTheRecord);
    harness.setOnline(true);

    const first = await runSyncPass(harness.engine, upload);
    // Nothing refused and nothing lost: the close is still waiting, not failed.
    expect(first.changes.rejected).toBe(0);
    expect((await harness.engine.pendingSummary()).failed).toBe(0);

    harness.setNow(new Date(NOW.getTime() + 20 * 60 * 1000));
    await runSyncPass(harness.engine, upload);

    expect(await history()).toEqual(['in_progress', 'done']);
    expect(await harness.engine.pendingSummary()).toEqual({
      pendingChanges: 0,
      pendingPhotos: 0,
      failed: 0,
      unacknowledgedConflicts: 0,
    });
  });
});
