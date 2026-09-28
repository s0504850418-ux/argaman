import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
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

/**
 * Signed URLs for ticket attachments.
 *
 * Objects are private and there is no public URL anywhere in the system, so
 * these two paths are the only way bytes ever move: a short-lived upload URL
 * issued with the record, and a short-lived download URL issued per request
 * after the same read check the ticket itself gets.
 *
 * The storage vendor is recorded rather than contacted — see the note on
 * `recordingStorage` — so what these cases prove is the part this system owns:
 * who may ask, which key gets signed, and when the answer is a refusal.
 */

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let strangerTechnician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let rivalOwner: { customerUserId: string; authUserId: string };
let siteId: string;
let ticketId: string;

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
  api.storage.uploads.length = 0;
  api.storage.downloads.length = 0;

  ownerAdmin = await createEmployee(pool, 'owner_admin');
  technician = await createEmployee(pool, 'technician', { fullName: 'On the job' });
  strangerTechnician = await createEmployee(pool, 'technician', { fullName: 'Somewhere else' });

  const customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Bakery branch');
  const planId = await createSitePlan(pool, siteId, ownerAdmin.employeeId);
  const visitId = await createVisit(pool, siteId, planId);
  await assignVisit(pool, visitId, technician.employeeId);

  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
  ticketId = await createTicket(pool, siteId, {
    visitId,
    status: 'in_progress',
    createdByEmployeeId: ownerAdmin.employeeId,
  });

  const rivalCustomerId = await createCustomer(pool, 'Deli');
  await createSite(pool, rivalCustomerId, 'Deli branch');
  rivalOwner = await createCustomerUser(pool, rivalCustomerId, 'primary_account_owner');
});

interface CreatedAttachment {
  id: string;
  upload_path: string;
  upload_url: string | null;
  upload_token: string | null;
  upload_status: string;
}

async function registerAfterPhoto(as: string): Promise<CreatedAttachment> {
  const response = await api.post(
    `/tickets/${ticketId}/attachments`,
    {
      file_name: 'after.jpg',
      declared_mime_type: 'image/jpeg',
      file_size_bytes: 204_800,
      tag: 'after',
    },
    { as },
  );
  return expectData<CreatedAttachment>(response);
}

/** Real JPEG magic bytes (0xFF 0xD8 0xFF...) — confirm now reads the object back and checks them. */
const JPEG_MAGIC_BYTES = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46,
]);

/** Stands in for the client's PUT to the signed upload URL, which this suite never performs for real. */
function simulateUpload(created: CreatedAttachment): void {
  api.storage.objects.set(`ticket-attachments/${created.upload_path}`, JPEG_MAGIC_BYTES);
}

describe('registering an attachment', () => {
  it('returns an upload URL for the key the server chose, not one the client named', async () => {
    const created = await registerAfterPhoto(technician.authUserId);

    expect(created.upload_path).toBe(`tickets/${ticketId}/${created.id}.jpg`);
    expect(created.upload_url).toBe(
      `https://storage.test/upload/ticket-attachments/${created.upload_path}`,
    );
    expect(created.upload_token).not.toBeNull();

    // The signature was asked for over exactly that key.
    expect(api.storage.uploads).toEqual([
      { bucket: 'ticket-attachments', key: created.upload_path, contentType: 'image/jpeg' },
    ]);
  });

  it('refuses a technician who is not on the visit, before signing anything', async () => {
    const response = await api.post(
      `/tickets/${ticketId}/attachments`,
      {
        file_name: 'after.jpg',
        declared_mime_type: 'image/jpeg',
        file_size_bytes: 1024,
        tag: 'after',
      },
      { as: strangerTechnician.authUserId },
    );

    expect(response.status).toBe(403);
    // Nothing was signed. A refusal that still mints a URL is not a refusal.
    expect(api.storage.uploads).toEqual([]);
  });

  it('records the attachment even though the bytes have not arrived', async () => {
    const created = await registerAfterPhoto(technician.authUserId);
    expect(created.upload_status).toBe('pending');

    const listed = expectData<{ items: { id: string; upload_status: string }[] }>(
      await api.get(`/tickets/${ticketId}/attachments`, { as: technician.authUserId }),
    );
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]!.upload_status).toBe('pending');
  });
});

describe('linking to an attachment', () => {
  it('signs a short-lived download URL once the upload is confirmed', async () => {
    const created = await registerAfterPhoto(technician.authUserId);
    simulateUpload(created);
    await api.post(
      `/tickets/${ticketId}/attachments/${created.id}/confirm`,
      {},
      { as: technician.authUserId },
    );

    const link = expectData<{ url: string; expires_in: number }>(
      await api.get(`/tickets/${ticketId}/attachments/${created.id}/url`, {
        as: technician.authUserId,
      }),
    );

    expect(link.url).toContain(created.upload_path);
    expect(link.expires_in).toBeGreaterThan(0);
    // Minutes, not hours: a link that outlives the permission that produced it
    // is a permission that cannot be revoked.
    expect(link.expires_in).toBeLessThanOrEqual(15 * 60);
    expect(api.storage.downloads[0]?.key).toBe(created.upload_path);
  });

  it('refuses to confirm a declared image/jpeg whose bytes are actually a PNG', async () => {
    const created = await registerAfterPhoto(technician.authUserId);
    // A PNG signature where the client declared image/jpeg — real bytes, just
    // not the type that was declared for them.
    api.storage.objects.set(
      `ticket-attachments/${created.upload_path}`,
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );

    const response = await api.post(
      `/tickets/${ticketId}/attachments/${created.id}/confirm`,
      {},
      { as: technician.authUserId },
    );

    expect(response.status).toBe(415);
    expect(errorCode(response)).toBe('UNSUPPORTED_FILE_TYPE');

    const listed = expectData<{ items: { id: string; upload_status: string }[] }>(
      await api.get(`/tickets/${ticketId}/attachments`, { as: technician.authUserId }),
    );
    expect(listed.items[0]!.upload_status).toBe('failed');
  });

  it('refuses to confirm before the bytes arrive, and stays pending for a retry', async () => {
    const created = await registerAfterPhoto(technician.authUserId);
    // No simulateUpload: the signed URL's PUT never happened.

    const response = await api.post(
      `/tickets/${ticketId}/attachments/${created.id}/confirm`,
      {},
      { as: technician.authUserId },
    );

    expect(response.status).toBe(404);
    expect(errorCode(response)).toBe('NOT_FOUND');

    const listed = expectData<{ items: { id: string; upload_status: string }[] }>(
      await api.get(`/tickets/${ticketId}/attachments`, { as: technician.authUserId }),
    );
    expect(listed.items[0]!.upload_status).toBe('pending');

    // The upload finishes; confirming again now succeeds.
    simulateUpload(created);
    const confirmed = await api.post(
      `/tickets/${ticketId}/attachments/${created.id}/confirm`,
      {},
      { as: technician.authUserId },
    );
    expect(confirmed.status).toBe(200);
  });

  it('refuses to link to bytes that never arrived', async () => {
    const created = await registerAfterPhoto(technician.authUserId);

    const response = await api.get(`/tickets/${ticketId}/attachments/${created.id}/url`, {
      as: technician.authUserId,
    });

    expect(response.status).toBe(404);
    expect(api.storage.downloads).toEqual([]);
  });

  it('lets the customer whose ticket it is see the photo', async () => {
    const created = await registerAfterPhoto(technician.authUserId);
    simulateUpload(created);
    await api.post(
      `/tickets/${ticketId}/attachments/${created.id}/confirm`,
      {},
      { as: technician.authUserId },
    );

    const response = await api.get(`/tickets/${ticketId}/attachments/${created.id}/url`, {
      as: accountOwner.authUserId,
    });

    expect(response.status).toBe(200);
  });

  it('refuses another customer, without signing anything', async () => {
    const created = await registerAfterPhoto(technician.authUserId);
    simulateUpload(created);
    await api.post(
      `/tickets/${ticketId}/attachments/${created.id}/confirm`,
      {},
      { as: technician.authUserId },
    );
    api.storage.downloads.length = 0;

    const response = await api.get(`/tickets/${ticketId}/attachments/${created.id}/url`, {
      as: rivalOwner.authUserId,
    });

    expect(response.status).toBe(403);
    expect(errorCode(response)).toBe('CROSS_TENANT_ACCESS_DENIED');
    expect(api.storage.downloads).toEqual([]);
  });

  it('refuses an attachment id that belongs to another ticket', async () => {
    const created = await registerAfterPhoto(technician.authUserId);
    const otherTicket = await createTicket(pool, siteId, {
      title: 'Another',
      createdByEmployeeId: ownerAdmin.employeeId,
    });

    const response = await api.get(`/tickets/${otherTicket}/attachments/${created.id}/url`, {
      as: ownerAdmin.authUserId,
    });

    expect(response.status).toBe(404);
  });
});
