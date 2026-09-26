import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createTestApi, errorCode } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  addAfterPhoto,
  createCustomer,
  createCustomerUser,
  createEmployee,
  createSite,
  createTicket,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * What leaves this system when something goes wrong.
 *
 * Two failures are being prevented, and both are the kind that are discovered
 * far too late. The first is an error reporter that receives every refused
 * permission and every failed validation, which buries the one entry that means
 * something under thousands that do not — and then gets muted. The second is a
 * credential in a log or an error report, which Doc 2 section 19.12 treats as
 * an absolute prohibition rather than a preference.
 *
 * The transport that talks to Sentry is a Deno file and is not exercised here.
 * The decision about *what* is reported, and what is stripped before it leaves,
 * is in the router — which is what these cases hold.
 */

let pool: Pool;
let api: TestApi;

let officeStaff: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let siteId: string;

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
  api.logs.length = 0;
  api.reports.length = 0;

  officeStaff = await createEmployee(pool, 'office_staff');
  technician = await createEmployee(pool, 'technician');

  const customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Bakery branch');
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
});

describe('what is reported, and what is only logged', () => {
  it('does not report a refused permission', async () => {
    const response = await api.get('/financial-dashboard', { as: technician.authUserId });

    expect(response.status).toBe(403);
    // The system working as designed. A reporter that receives these is a
    // reporter somebody turns off within a month.
    expect(api.reports).toEqual([]);
    expect(api.logs.length).toBeGreaterThan(0);
  });

  it('does not report a failed validation', async () => {
    const response = await api.post(
      '/tickets',
      { site_id: 'not-a-uuid', title: '' },
      { as: accountOwner.authUserId },
    );

    expect(response.status).toBe(422);
    expect(api.reports).toEqual([]);
  });

  it('does not report a route that does not exist', async () => {
    const response = await api.get('/nonexistent', { as: officeStaff.authUserId });

    expect(response.status).toBe(404);
    expect(api.reports).toEqual([]);
  });

  it('does not report a throttled caller', async () => {
    // Hitting a limit is the limit working. It belongs in the log, where a
    // pattern of it can be noticed, not in front of a person at three in the
    // morning.
    const at = new Date('2026-03-10T08:00:00.000Z');
    for (let attempt = 0; attempt < 12; attempt += 1) {
      await api.get('/search?q=bakery', { as: officeStaff.authUserId, now: at });
    }

    expect(api.reports).toEqual([]);
  });

  it('reports a server-side fault, which is the case that means something', async () => {
    /*
     * A genuine 500: the database fails underneath a read. Not a business
     * refusal and not a validation failure — an unhandled condition, which is
     * exactly what an operator wants in front of them. (It used to be a
     * malformed path id; the router now answers that with 404.)
     */
    api.failNextQuery(/from public.sites/);
    const response = await api.get('/sites', {
      as: officeStaff.authUserId,
    });

    expect(response.status).toBe(500);
    expect(errorCode(response)).toBe('INTERNAL_ERROR');
    expect(api.reports).toHaveLength(1);
  });

  it('gives the report the same request id the caller was given', async () => {
    api.failNextQuery(/from public.sites/);
    const response = await api.get('/sites', {
      as: officeStaff.authUserId,
    });

    const body = response.body as { meta: { request_id: string } };
    // The correlation id is what turns "it did not work" into a specific line
    // in the log. It has to be the same one on both sides.
    expect(api.reports[0]?.['request_id']).toBe(body.meta.request_id);
  });

  it('tells the caller nothing about the cause', async () => {
    api.failNextQuery(/from public.sites/);
    const response = await api.get('/sites', {
      as: officeStaff.authUserId,
    });

    const body = response.body as { error: { message: string; code: string } };
    // API_CONTRACTS.md §2 forbids stack traces and internal exceptions in a
    // response body. The detail goes to the log, under the same request id.
    expect(body.error.message).not.toContain('driver fault');
    expect(body.error.message).not.toContain('connection reset');
    expect(JSON.stringify(response.body)).not.toContain('stack');
  });
});

describe('what never reaches a log or a report', () => {
  it('strips a credential out of a failure before either sees it', async () => {
    // Forced through the real path: a body carrying credential-shaped keys, on
    // a request that fails. Redaction runs centrally so no call site can
    // forget, and this is what proves it runs before the sinks.
    await api.post(
      '/tickets',
      {
        site_id: 'not-a-uuid',
        title: 'x',
        password: 'hunter2',
        access_token: 'eyJhbGciOiJIUzI1NiJ9.secret',
        service_role_key: 'sk-live-should-never-appear',
      },
      { as: accountOwner.authUserId },
    );

    const everything = JSON.stringify({ logs: api.logs, reports: api.reports });

    expect(everything).not.toContain('hunter2');
    expect(everything).not.toContain('sk-live-should-never-appear');
    expect(everything).not.toContain('eyJhbGciOiJIUzI1NiJ9');
  });

  it('never logs the bearer token the request arrived with', async () => {
    api.failNextQuery(/from public.sites/);
    await api.get('/sites', { as: officeStaff.authUserId });
    expect(api.reports).toHaveLength(1);

    const everything = JSON.stringify({ logs: api.logs, reports: api.reports });
    // The auth user id is the token in this harness; in production it is a JWT.
    // Neither belongs in a log line.
    expect(everything).not.toContain('Bearer');
    expect(everything).not.toContain('authorization');
  });

  it('never logs a signed URL, even on the request that produced one', async () => {
    /*
     * A signed download link is a bearer credential with a short life. It is
     * produced, handed to the caller, and not recorded — a link in a log
     * outlives the request that made it and can be replayed by whoever reads
     * the log afterwards.
     *
     * Exercised through the real path rather than asserted about an empty log:
     * a real attachment, a real signing call, and then a deliberately failing
     * request on the same endpoint so there is a log entry to inspect.
     */
    const ticketId = await createTicket(pool, siteId, {
      createdByEmployeeId: officeStaff.employeeId,
    });
    const attachmentId = await addAfterPhoto(pool, ticketId, technician.employeeId);

    const signed = await api.get(`/tickets/${ticketId}/attachments/${attachmentId}/url`, {
      as: officeStaff.authUserId,
    });
    expect(signed.status).toBe(200);

    const url = (signed.body as { data: { url: string } }).data.url;
    expect(url).toContain('storage.test/download');

    // A failure on the same resource, so the sinks have something in them.
    api.failNextQuery(/ticket_attachments/);
    await api.get(`/tickets/${ticketId}/attachments/${attachmentId}/url`, {
      as: officeStaff.authUserId,
    });
    expect(api.reports).toHaveLength(1);

    const everything = JSON.stringify({ logs: api.logs, reports: api.reports });
    expect(everything).not.toContain(url);
    expect(everything).not.toContain('storage.test/download');
  });
});

describe('the correlation id every request carries', () => {
  it('returns one on a success as well as on a failure', async () => {
    const success = await api.get('/me', { as: officeStaff.authUserId });
    const failure = await api.get('/financial-dashboard', { as: technician.authUserId });

    for (const call of [success, failure]) {
      const body = call.body as { meta?: { request_id?: string } };
      // Both apps show the first eight characters to a person. A support call
      // quoting them has to find something.
      expect(body.meta?.request_id).toMatch(/^[0-9a-f-]{36}$/);
    }
  });

  it('gives every request its own', async () => {
    const first = await api.get('/me', { as: officeStaff.authUserId });
    const second = await api.get('/me', { as: officeStaff.authUserId });

    const idOf = (call: { body: unknown }) =>
      (call.body as { meta: { request_id: string } }).meta.request_id;

    expect(idOf(first)).not.toBe(idOf(second));
  });
});
