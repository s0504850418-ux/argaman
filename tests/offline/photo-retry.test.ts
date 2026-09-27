import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { SyncEngine, createMemoryStore, guardPhotoUpload } from '@argaman/offline-core';
import type { LocalStore, PhotoUploader, StoragePut } from '@argaman/offline-core';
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
import { ProcessKilled, killableStore } from '../helpers/killable-store.ts';
import { createOfflineHarness } from '../helpers/offline.ts';
import type { FaultRule, NetworkFault, OfflineHarness } from '../helpers/offline.ts';

/**
 * OFFLINE_SYNC_SPEC.md §9: "Simulate photo upload failure + retry" — and the
 * outcome that matters, one attachment whose bytes really arrived.
 *
 * A photo travels in three steps (§6): the record, the bytes to the signed
 * URL, the confirmation. Each can fail on its own, and a failure in the
 * middle is the dangerous one: the server holds a record, the device holds
 * the file, and the next attempt must neither register a second record nor
 * confirm bytes it never sent.
 *
 * The object store is the suite's recording stand-in (`../helpers/api.ts`):
 * the signing is recorded, and the "upload" below writes the bytes into it at
 * the key the server signed, so a confirmation with nothing behind it shows
 * up as a record marked uploaded over an empty key.
 */

let pool: Pool;
let api: TestApi;

let technician: { employeeId: string; authUserId: string };
let ticketId: string;

const NOW = new Date('2026-09-10T06:00:00.000Z');
const PAST_ANY_BACKOFF_MS = 20 * 60 * 1000;
const PHOTO_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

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
    status: 'in_progress',
    createdByEmployeeId: officeStaff.employeeId,
  });
});

interface StoredAttachment {
  id: string;
  storage_key: string;
  upload_status: string;
}

async function attachments(): Promise<StoredAttachment[]> {
  return expectData<{ items: StoredAttachment[] }>(
    await api.get(`/tickets/${ticketId}/attachments`, { as: technician.authUserId }),
  ).items;
}

function bytesAt(key: string): Uint8Array | undefined {
  return api.storage.objects.get(`${TICKET_ATTACHMENTS_BUCKET}/${key}`);
}

/**
 * The device's upload: writes the photo's bytes at the key the server signed.
 * `failures` makes the next n uploads fail before any byte is stored.
 */
function deviceUpload(): { upload: PhotoUploader; calls: string[]; fail: (n: number) => void } {
  const calls: string[] = [];
  let failures = 0;
  return {
    calls,
    fail: (n) => {
      failures = n;
    },
    upload: (input) => {
      calls.push(input.uploadPath);
      if (failures > 0) {
        failures -= 1;
        return Promise.reject(new Error('connection reset'));
      }
      api.storage.objects.set(`${TICKET_ATTACHMENTS_BUCKET}/${input.uploadPath}`, PHOTO_BYTES);
      return Promise.resolve();
    },
  };
}

async function queueAfterPhoto(engine: SyncEngine): Promise<void> {
  await engine.queuePhoto({
    ticketId,
    localUri: 'file:///data/user/0/argaman/cache/after.jpg',
    sizeBytes: PHOTO_BYTES.length,
    mimeType: 'image/jpeg',
    tag: 'after',
    clientChangeId: randomUUID(),
  });
}

function later(harness: OfflineHarness): void {
  harness.setNow(new Date(harness.now().getTime() + PAST_ANY_BACKOFF_MS));
}

function once(fault: NetworkFault, matches: (method: string, path: string) => boolean): FaultRule {
  let fired = false;
  return ({ method, path }) => {
    if (fired || !matches(method, path)) return null;
    fired = true;
    return fault;
  };
}

const createsRecord = (method: string, path: string) =>
  method === 'POST' && /^\/tickets\/[^/]+\/attachments$/.test(path);
const confirms = (method: string, path: string) =>
  method === 'POST' && /\/attachments\/[^/]+\/confirm$/.test(path);

/** The one property every test ends on: one record, confirmed, with its bytes. */
async function expectOneDeliveredPhoto(harness: { engine: SyncEngine }): Promise<void> {
  const stored = await attachments();
  expect(stored).toHaveLength(1);
  expect(stored[0]!.upload_status).toBe('uploaded');
  expect(bytesAt(stored[0]!.storage_key)).toEqual(PHOTO_BYTES);
  expect((await harness.engine.pendingSummary()).pendingPhotos).toBe(0);
}

describe('the bytes fail to upload', () => {
  it('sends them again on the retry, and confirms only once they arrived', async () => {
    const harness = createOfflineHarness(api, { as: technician.authUserId, now: NOW });
    const device = deviceUpload();
    await queueAfterPhoto(harness.engine);

    device.fail(1);
    const first = await harness.engine.uploadPhotos(device.upload);
    expect(first).toEqual({ uploaded: 0, failed: 0, deferred: 1 });
    // The record exists — it is what lets the ticket be closed — and nothing
    // claims its bytes arrived.
    const [pending] = await attachments();
    expect(pending?.upload_status).toBe('pending');
    expect(bytesAt(pending!.storage_key)).toBeUndefined();

    later(harness);
    const second = await harness.engine.uploadPhotos(device.upload);

    expect(second).toEqual({ uploaded: 1, failed: 0, deferred: 0 });
    // Sent twice to the one key: the retry did not skip the bytes.
    expect(device.calls).toEqual([pending!.storage_key, pending!.storage_key]);
    await expectOneDeliveredPhoto(harness);
  });

  it('keeps retrying through several failures without a second record', async () => {
    const harness = createOfflineHarness(api, { as: technician.authUserId, now: NOW });
    const device = deviceUpload();
    await queueAfterPhoto(harness.engine);

    device.fail(3);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await harness.engine.uploadPhotos(device.upload);
      later(harness);
    }

    expect(device.calls).toHaveLength(4);
    await expectOneDeliveredPhoto(harness);
  });
});

describe('an answer lost after the server acted', () => {
  it('registers one record when the answer to the registration is lost', async () => {
    const harness = createOfflineHarness(api, { as: technician.authUserId, now: NOW });
    const device = deviceUpload();
    await queueAfterPhoto(harness.engine);

    harness.setFault(once('drop_response', createsRecord));
    await harness.engine.uploadPhotos(device.upload);
    // The server made the record; the device never learned its id.
    expect(await attachments()).toHaveLength(1);
    expect((await harness.store.listPhotos())[0]?.attachmentId).toBeNull();

    later(harness);
    await harness.engine.uploadPhotos(device.upload);

    await expectOneDeliveredPhoto(harness);
  });

  it('delivers once when the answer to the confirmation is lost', async () => {
    const harness = createOfflineHarness(api, { as: technician.authUserId, now: NOW });
    const device = deviceUpload();
    await queueAfterPhoto(harness.engine);

    harness.setFault(once('drop_response', confirms));
    const first = await harness.engine.uploadPhotos(device.upload);
    expect(first.uploaded).toBe(0);
    // Confirmed on the server, still queued on the device.
    expect((await attachments())[0]?.upload_status).toBe('uploaded');
    expect(await harness.store.listPhotos()).toHaveLength(1);

    later(harness);
    await harness.engine.uploadPhotos(device.upload);

    await expectOneDeliveredPhoto(harness);
  });
});

describe('the app killed while a photo is on its way', () => {
  it('delivers one photo wherever the kill falls, before or after any write', async () => {
    // How many store writes one clean photo pass makes.
    const probe = killableStore(createMemoryStore());
    const probeHarness = createOfflineHarness(api, {
      as: technician.authUserId,
      now: NOW,
      store: probe.store,
    });
    await queueAfterPhoto(probeHarness.engine);
    const queued = probe.writes.length;
    await probeHarness.engine.uploadPhotos(deviceUpload().upload);
    const passWrites = probe.writes.length - queued;
    expect(passWrites).toBeGreaterThanOrEqual(3);

    for (let nth = 1; nth <= passWrites; nth += 1) {
      for (const landed of [false, true]) {
        const label = `kill ${landed ? 'after' : 'before'} write ${String(nth)}`;
        await truncateAttachments();
        const disk: LocalStore = createMemoryStore();
        const dying = killableStore(disk);
        const harness = createOfflineHarness(api, {
          as: technician.authUserId,
          now: NOW,
          store: dying.store,
        });
        const device = deviceUpload();
        await queueAfterPhoto(harness.engine);

        dying.killAtWrite({ nth, landed });
        await expect(harness.engine.uploadPhotos(device.upload), label).rejects.toBeInstanceOf(
          ProcessKilled,
        );

        // Next launch, over what the dead one left on disk.
        const next = new SyncEngine({
          store: disk,
          api: harness.api,
          now: () => harness.now(),
          newId: () => randomUUID(),
          random: () => 0,
        });
        await next.uploadPhotos(device.upload);

        const stored = await attachments();
        expect(stored, label).toHaveLength(1);
        expect(stored[0]!.upload_status, label).toBe('uploaded');
        expect(bytesAt(stored[0]!.storage_key), label).toEqual(PHOTO_BYTES);
        expect(await disk.listPhotos(), label).toEqual([]);
      }
    }
  });
});

async function truncateAttachments(): Promise<void> {
  await pool.query(`delete from public.ticket_attachments where ticket_id = $1`, [ticketId]);
  api.storage.objects.clear();
}

/**
 * The object store as it really answers, around the uploader the app ships.
 *
 * The stand-in above overwrites a key freely. Supabase Storage does not: a
 * signed upload URL issued without upsert — which is how the Edge Function
 * issues them — refuses a second upload to a key that already holds an
 * object, with "The resource already exists" (HTTP 400, statusCode "409").
 * That is the answer a retry gets after its first upload landed and the
 * confirmation's answer was lost. Modelled here from storage-js 2.116's error
 * shape; that the live service answers exactly so is checked on a device or
 * against Staging, not here.
 */
function storageThatWillNotOverwrite(): { put: StoragePut; puts: string[]; stall: () => void } {
  const puts: string[] = [];
  let stallNext = false;
  return {
    puts,
    stall: () => {
      stallNext = true;
    },
    put: (input) => {
      puts.push(input.uploadPath);
      if (stallNext) {
        stallNext = false;
        return new Promise(() => undefined);
      }
      const key = `${TICKET_ATTACHMENTS_BUCKET}/${input.uploadPath}`;
      if (api.storage.objects.has(key)) {
        return Promise.resolve({
          error: { message: 'The resource already exists', status: 400, statusCode: '409' },
        });
      }
      api.storage.objects.set(key, PHOTO_BYTES);
      return Promise.resolve({ error: null });
    },
  };
}

describe('the uploader the app ships', () => {
  it('delivers once when the confirmation’s answer is lost and the store will not overwrite', async () => {
    const harness = createOfflineHarness(api, { as: technician.authUserId, now: NOW });
    const storage = storageThatWillNotOverwrite();
    const upload = guardPhotoUpload(storage.put, { timeoutMs: 1_000 });
    await queueAfterPhoto(harness.engine);

    harness.setFault(once('drop_response', confirms));
    await harness.engine.uploadPhotos(upload);
    later(harness);
    const retry = await harness.engine.uploadPhotos(upload);

    // The second upload was refused as a duplicate — the bytes were already
    // there — and the photo was confirmed rather than retried for ever.
    expect(storage.puts).toHaveLength(2);
    expect(retry).toEqual({ uploaded: 1, failed: 0, deferred: 0 });
    await expectOneDeliveredPhoto(harness);
  });

  it('abandons an upload that stalls, so the sync pass ends, and delivers on the retry', async () => {
    const harness = createOfflineHarness(api, { as: technician.authUserId, now: NOW });
    const storage = storageThatWillNotOverwrite();
    const upload = guardPhotoUpload(storage.put, { timeoutMs: 100 });
    await queueAfterPhoto(harness.engine);

    storage.stall();
    const first = await harness.engine.uploadPhotos(upload);
    expect(first).toEqual({ uploaded: 0, failed: 0, deferred: 1 });
    const [waiting] = await harness.store.listPhotos();
    expect(waiting?.status).toBe('pending');
    expect(waiting?.lastError).not.toBeNull();

    later(harness);
    await harness.engine.uploadPhotos(upload);

    await expectOneDeliveredPhoto(harness);
  });
});

describe('a photo still unsent when its idempotency record is gone', () => {
  it('gets its own record back, with a fresh upload URL, instead of a server error for ever', async () => {
    // The record was registered and the bytes kept failing. A day later the
    // daily maintenance has pruned the idempotency record (24 hours,
    // IDEMPOTENCY_RETENTION_HOURS), so the next registration is no longer a
    // replay: it reaches the handler, with the same client_change_id.
    const harness = createOfflineHarness(api, { as: technician.authUserId, now: NOW });
    const device = deviceUpload();
    await queueAfterPhoto(harness.engine);
    device.fail(1);
    await harness.engine.uploadPhotos(device.upload);
    const [registered] = await attachments();

    await pool.query(`delete from public.idempotency_keys`);
    harness.setNow(new Date(NOW.getTime() + 26 * 60 * 60 * 1000));
    const signedBefore = api.storage.uploads.length;
    const retry = await harness.engine.uploadPhotos(device.upload);

    expect(retry).toEqual({ uploaded: 1, failed: 0, deferred: 0 });
    // The same record, signed afresh — not a second record, and not a 500.
    expect((await attachments()).map((row) => row.id)).toEqual([registered!.id]);
    expect(api.storage.uploads.length).toBe(signedBefore + 1);
    await expectOneDeliveredPhoto(harness);
  });

  it('refuses a client_change_id already used for another ticket’s photo', async () => {
    const clientChangeId = randomUUID();
    const body = {
      file_name: 'after.jpg',
      declared_mime_type: 'image/jpeg',
      file_size_bytes: 3,
      tag: 'after',
      client_change_id: clientChangeId,
    };
    expectData(
      await api.post(`/tickets/${ticketId}/attachments`, body, { as: technician.authUserId }),
    );
    const other = await createTicket(pool, await siteOf(ticketId), {
      visitId: await visitOf(ticketId),
      status: 'in_progress',
      createdByEmployeeId: technician.employeeId,
    });

    const reused = await api.post(`/tickets/${other}/attachments`, body, {
      as: technician.authUserId,
    });

    // Answered with neither record: the id belongs to another photo.
    expect(reused.status).toBe(409);
    expect(await attachments()).toHaveLength(1);
  });
});

async function siteOf(id: string): Promise<string> {
  const { rows } = await pool.query<{ site_id: string }>(
    `select site_id from public.tickets where id = $1`,
    [id],
  );
  return rows[0]!.site_id;
}

async function visitOf(id: string): Promise<string> {
  const { rows } = await pool.query<{ visit_id: string }>(
    `select visit_id from public.tickets where id = $1`,
    [id],
  );
  return rows[0]!.visit_id;
}
