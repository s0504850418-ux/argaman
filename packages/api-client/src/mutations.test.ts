import { describe, expect, it, vi } from 'vitest';

import { ApiClient } from './client.ts';
import {
  cancelTicket,
  confirmTicketAttachment,
  createTicket,
  createTicketAttachment,
  getTechnicianDay,
  updateTicketStatus,
  updateVisitStatus,
} from './mutations.ts';

/**
 * The offline contract, at the client boundary.
 *
 * A change made with no signal carries a `client_change_id` that is both the
 * queue key on the device and the idempotency key on the server. If the two
 * ever differ, a replayed change becomes a second ticket or a second status
 * transition — so the case that matters most here is that one value ends up in
 * both places without a caller having to remember.
 */

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function stubFetch(data: unknown = {}): ReturnType<typeof vi.fn> {
  return vi
    .fn()
    .mockImplementation(() =>
      Promise.resolve(jsonResponse(200, { success: true, data, meta: { request_id: 'r1' } })),
    );
}

function clientWith(doFetch: ReturnType<typeof vi.fn>): ApiClient {
  return new ApiClient({
    baseUrl: 'https://api.test/api/v1',
    getAccessToken: () => 'token',
    fetch: doFetch as typeof globalThis.fetch,
    newIdempotencyKey: () => 'generated-key',
  });
}

function callOf(doFetch: ReturnType<typeof vi.fn>, index = 0): [string, RequestInit] {
  return doFetch.mock.calls[index] as [string, RequestInit];
}

function headersOf(init: RequestInit): Record<string, string> {
  return init.headers as Record<string, string>;
}

describe('client_change_id as the idempotency key', () => {
  it('reuses the offline queue key as the idempotency key when creating a ticket', async () => {
    const doFetch = stubFetch({ id: 't1' });

    await createTicket(clientWith(doFetch), {
      site_id: 's1',
      title: 'דלת תקועה',
      client_change_id: 'aa11bb22-0000-4000-8000-000000000001',
    });

    const [url, init] = callOf(doFetch);
    expect(url).toBe('https://api.test/api/v1/tickets');
    expect(headersOf(init)['Idempotency-Key']).toBe('aa11bb22-0000-4000-8000-000000000001');
  });

  it('generates a key when the caller has no queue entry to reuse', async () => {
    const doFetch = stubFetch({ id: 't1' });

    await createTicket(clientWith(doFetch), { site_id: 's1', title: 'ללא מזהה' });

    expect(headersOf(callOf(doFetch)[1])['Idempotency-Key']).toBe('generated-key');
  });

  it('lets an explicit key win, so a driven retry stays one operation', async () => {
    const doFetch = stubFetch({ id: 't1' });

    await createTicket(
      clientWith(doFetch),
      { site_id: 's1', title: 'x', client_change_id: 'from-queue' },
      { idempotencyKey: 'from-caller' },
    );

    expect(headersOf(callOf(doFetch)[1])['Idempotency-Key']).toBe('from-caller');
  });

  it('carries the key through a status change too', async () => {
    const doFetch = stubFetch({ id: 't1' });

    await updateTicketStatus(clientWith(doFetch), 't1', {
      status: 'done',
      client_change_id: 'change-1',
    });

    const [url, init] = callOf(doFetch);
    expect(url).toBe('https://api.test/api/v1/tickets/t1/status');
    expect(init.method).toBe('PATCH');
    expect(headersOf(init)['Idempotency-Key']).toBe('change-1');
  });
});

describe('request shapes', () => {
  it('sends the expected version so a stale offline change conflicts instead of overwriting', async () => {
    const doFetch = stubFetch({ id: 't1' });

    await updateTicketStatus(clientWith(doFetch), 't1', {
      status: 'in_progress',
      expected_version: 4,
    });

    expect(JSON.parse(callOf(doFetch)[1].body as string)).toMatchObject({
      status: 'in_progress',
      expected_version: 4,
    });
  });

  it('cancels a ticket through its own endpoint, not through a status write', async () => {
    const doFetch = stubFetch({ id: 't1' });

    await cancelTicket(clientWith(doFetch), 't1', { reason: 'כבר לא נחוץ' });

    const [url, init] = callOf(doFetch);
    expect(url).toBe('https://api.test/api/v1/tickets/t1/cancel');
    expect(init.method).toBe('POST');
  });

  it('registers an attachment and then confirms it by id', async () => {
    const doFetch = stubFetch({ id: 'a1', upload_path: 'tickets/t1/a1.jpg' });
    const client = clientWith(doFetch);

    const created = await createTicketAttachment(client, 't1', {
      file_name: 'after.jpg',
      declared_mime_type: 'image/jpeg',
      file_size_bytes: 2048,
      tag: 'after',
    });
    expect(created.upload_path).toBe('tickets/t1/a1.jpg');
    expect(callOf(doFetch, 0)[0]).toBe('https://api.test/api/v1/tickets/t1/attachments');

    await confirmTicketAttachment(client, 't1', 'a1');
    expect(callOf(doFetch, 1)[0]).toBe('https://api.test/api/v1/tickets/t1/attachments/a1/confirm');
  });

  it('reads a technician day as one request with the date as a query parameter', async () => {
    const doFetch = stubFetch({ date: '2026-03-01', visits: [] });

    const day = await getTechnicianDay(clientWith(doFetch), 'e1', '2026-03-01');

    expect(day.visits).toEqual([]);
    expect(callOf(doFetch)[0]).toBe('https://api.test/api/v1/technicians/e1/day?date=2026-03-01');
  });

  it('moves a visit through its own status endpoint', async () => {
    const doFetch = stubFetch({ id: 'v1', site_id: 's1', status: 'in_progress', version: 2 });

    const updated = await updateVisitStatus(clientWith(doFetch), 'v1', { status: 'in_progress' });

    expect(updated.version).toBe(2);
    expect(callOf(doFetch)[0]).toBe('https://api.test/api/v1/visits/v1/status');
  });
});
