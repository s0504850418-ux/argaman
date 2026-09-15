import { describe, expect, it, vi } from 'vitest';

import { ApiClient, ApiClientError } from './client.ts';
import { assignVisit, listEmployees, listTickets } from './resources.ts';

/**
 * The client is what every app sees the API through, so what it does with a
 * failure matters as much as what it does with a success: a swallowed error
 * code is a screen that silently shows nothing.
 */

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function clientWith(
  fetchImpl: ReturnType<typeof vi.fn>,
  token: string | null = 'test-token',
): ApiClient {
  return new ApiClient({
    baseUrl: 'https://api.test/api/v1',
    getAccessToken: () => token,
    fetch: fetchImpl as typeof globalThis.fetch,
    newIdempotencyKey: () => 'fixed-key',
  });
}

describe('requests', () => {
  it('sends the bearer token and asks for JSON', async () => {
    const doFetch = vi
      .fn()
      .mockResolvedValue(
        jsonResponse(200, { success: true, data: { items: [] }, meta: { request_id: 'r1' } }),
      );

    await listTickets(clientWith(doFetch));

    const [, init] = doFetch.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Bearer test-token');
    expect(headers['Accept']).toBe('application/json');
  });

  it('omits the authorization header when there is no session', async () => {
    const doFetch = vi
      .fn()
      .mockResolvedValue(
        jsonResponse(200, { success: true, data: { items: [] }, meta: { request_id: 'r1' } }),
      );

    await listTickets(clientWith(doFetch, null));

    const [, init] = doFetch.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['Authorization']).toBeUndefined();
  });

  it('sends an idempotency key on a state-changing request and none on a read', async () => {
    const doFetch = vi.fn().mockImplementation(() =>
      Promise.resolve(
        jsonResponse(200, {
          success: true,
          data: { visit_id: 'v1', employee_ids: ['e1'], items: [] },
          meta: { request_id: 'r1' },
        }),
      ),
    );
    const client = clientWith(doFetch);

    await assignVisit(client, 'v1', { assignments: [{ employee_id: 'e1' }] });
    const [, postInit] = doFetch.mock.calls[0] as [string, RequestInit];
    expect((postInit.headers as Record<string, string>)['Idempotency-Key']).toBe('fixed-key');

    await listTickets(client);
    const [, getInit] = doFetch.mock.calls[1] as [string, RequestInit];
    expect((getInit.headers as Record<string, string>)['Idempotency-Key']).toBeUndefined();
  });

  it('reuses a caller-supplied key, so a driven retry stays one operation', async () => {
    const doFetch = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        success: true,
        data: { visit_id: 'v1', employee_ids: [] },
        meta: { request_id: 'r1' },
      }),
    );

    await assignVisit(
      clientWith(doFetch),
      'v1',
      { assignments: [{ employee_id: 'e1' }] },
      { idempotencyKey: 'caller-key' },
    );

    const [, init] = doFetch.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe('caller-key');
  });

  it('builds the query string and drops empty values', async () => {
    const doFetch = vi
      .fn()
      .mockResolvedValue(
        jsonResponse(200, { success: true, data: { items: [] }, meta: { request_id: 'r1' } }),
      );

    await listTickets(clientWith(doFetch), { status: 'open', site_id: undefined, limit: 25 });

    const [url] = doFetch.mock.calls[0] as [string];
    expect(url).toBe('https://api.test/api/v1/tickets?status=open&limit=25');
  });

  it('does not double the slash between base and path', async () => {
    const doFetch = vi
      .fn()
      .mockResolvedValue(
        jsonResponse(200, { success: true, data: { items: [] }, meta: { request_id: 'r1' } }),
      );

    const client = new ApiClient({
      baseUrl: 'https://api.test/api/v1/',
      getAccessToken: () => 'token',
      fetch: doFetch as typeof globalThis.fetch,
    });
    await listEmployees(client);

    const [url] = doFetch.mock.calls[0] as [string];
    expect(url).toBe('https://api.test/api/v1/employees');
  });
});

describe('failures', () => {
  it('turns an error envelope into a thrown error carrying the code', async () => {
    // A fresh Response per call: a body can only be read once, so reusing one
    // instance would make the second assertion fail for the wrong reason.
    const doFetch = vi.fn().mockImplementation(() =>
      Promise.resolve(
        jsonResponse(403, {
          success: false,
          error: { code: 'ROLE_NOT_PERMITTED', message: 'אין לך הרשאה לבצע פעולה זו.' },
          meta: { request_id: 'req-42' },
        }),
      ),
    );

    await expect(listTickets(clientWith(doFetch))).rejects.toThrowError(ApiClientError);

    try {
      await listTickets(clientWith(doFetch));
      expect.unreachable('should have thrown');
    } catch (error) {
      const apiError = error as ApiClientError;
      expect(apiError.code).toBe('ROLE_NOT_PERMITTED');
      expect(apiError.status).toBe(403);
      // The request id is what makes a support call traceable to a log line.
      expect(apiError.requestId).toBe('req-42');
    }
  });

  it('carries the offending field through for a validation error', async () => {
    const doFetch = vi.fn().mockResolvedValue(
      jsonResponse(422, {
        success: false,
        error: { code: 'VALIDATION_FAILED', message: 'כותרת הוא שדה חובה.', field: 'title' },
        meta: { request_id: 'r1' },
      }),
    );

    try {
      await listTickets(clientWith(doFetch));
      expect.unreachable('should have thrown');
    } catch (error) {
      expect((error as ApiClientError).field).toBe('title');
    }
  });

  it('reports a transport failure as its own code rather than leaking the cause', async () => {
    const doFetch = vi.fn().mockRejectedValue(new Error('ECONNREFUSED 127.0.0.1:54321'));

    try {
      await listTickets(clientWith(doFetch));
      expect.unreachable('should have thrown');
    } catch (error) {
      const apiError = error as ApiClientError;
      expect(apiError.code).toBe('NETWORK_ERROR');
      expect(apiError.message).not.toContain('ECONNREFUSED');
    }
  });

  it('reports JSON that is not the envelope as a malformed response, never a raw TypeError', async () => {
    const bodies: [number, unknown][] = [
      [502, { message: 'Bad gateway' }],
      [500, null],
      [503, ['upstream', 'down']],
      [400, { success: false }],
      [400, { success: false, error: 'VALIDATION_FAILED' }],
      [400, { success: false, error: { code: 42, message: 'x' } }],
      [404, { success: false, error: { message: 'no code' } }],
      [200, { ok: true }],
      [200, { success: true }],
      [200, 'a string'],
    ];

    for (const [status, body] of bodies) {
      const doFetch = vi.fn().mockResolvedValue(jsonResponse(status, body));
      const thrown = await listTickets(clientWith(doFetch)).then(
        () => null,
        (error: unknown) => error,
      );
      const label = `${String(status)} ${JSON.stringify(body)}`;
      expect(thrown, label).toBeInstanceOf(ApiClientError);
      expect((thrown as ApiClientError).code, label).toBe('MALFORMED_RESPONSE');
      expect((thrown as ApiClientError).status, label).toBe(status);
    }
  });

  it('still carries a real error envelope through unchanged', async () => {
    const doFetch = vi.fn().mockResolvedValue(
      jsonResponse(409, {
        success: false,
        error: { code: 'VERSION_CONFLICT', message: 'עודכן', current: { version: 3 } },
        meta: { request_id: 'req-1' },
      }),
    );
    const thrown = (await listTickets(clientWith(doFetch)).then(
      () => null,
      (error: unknown) => error,
    )) as ApiClientError;
    expect(thrown).toMatchObject({ code: 'VERSION_CONFLICT', status: 409, requestId: 'req-1' });
    expect(thrown.current).toEqual({ version: 3 });
  });

  it('reports a non-JSON response instead of crashing on the parse', async () => {
    const doFetch = vi.fn().mockResolvedValue(new Response('<html>502</html>', { status: 502 }));

    try {
      await listTickets(clientWith(doFetch));
      expect.unreachable('should have thrown');
    } catch (error) {
      expect((error as ApiClientError).code).toBe('MALFORMED_RESPONSE');
    }
  });
});

describe('resource wrappers', () => {
  it('unwraps a list into items and meta', async () => {
    const doFetch = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        success: true,
        data: { items: [{ id: 't1', title: 'One' }] },
        meta: { request_id: 'r1', next_cursor: 'abc' },
      }),
    );

    const result = await listTickets(clientWith(doFetch));
    expect(result.items).toHaveLength(1);
    expect(result.meta.next_cursor).toBe('abc');
  });

  it('sends the full assignment set, which is what makes reassignment idempotent', async () => {
    const doFetch = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        success: true,
        data: { visit_id: 'v1', employee_ids: ['e1', 'e2'] },
        meta: { request_id: 'r1' },
      }),
    );

    await assignVisit(clientWith(doFetch), 'v1', {
      assignments: [{ employee_id: 'e1' }, { employee_id: 'e2', role_on_visit: 'assisting' }],
    });

    const [, init] = doFetch.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      assignments: [{ employee_id: 'e1' }, { employee_id: 'e2', role_on_visit: 'assisting' }],
    });
  });
});
