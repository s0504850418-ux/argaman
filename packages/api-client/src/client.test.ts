import { describe, expect, it, vi } from 'vitest';

import { ApiClient, ApiClientError, accessTokenSubject } from './client.ts';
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

/**
 * A request that never answers.
 *
 * A technician in a basement is often not offline but half-online: the socket
 * opens, the request leaves, and nothing comes back. React Native's Android
 * networking sets no timeout of its own, so without a deadline here the sync
 * engine would wait on that request for as long as the app stays open, and no
 * later sync would start behind it (OFFLINE_SYNC_SPEC.md §4.6 asks for a retry
 * with backoff, which needs the attempt to end first).
 */
describe('a deadline', () => {
  /** A fetch that answers only by rejecting when the caller aborts it. */
  function hangingFetch(): ReturnType<typeof vi.fn> {
    return vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          if (signal === undefined || signal === null) return;
          const abort = () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          };
          // As the platform's fetch does: a signal already aborted rejects at once.
          if (signal.aborted) abort();
          else signal.addEventListener('abort', abort);
        }),
    );
  }

  it('abandons a request that has not answered in time, as a network failure', async () => {
    const doFetch = hangingFetch();
    const client = new ApiClient({
      baseUrl: 'https://api.test/api/v1',
      getAccessToken: () => 'test-token',
      fetch: doFetch as typeof globalThis.fetch,
      timeoutMs: 20,
    });

    const thrown = await listTickets(client).then(
      () => null,
      (error: unknown) => error,
    );

    expect(thrown).toBeInstanceOf(ApiClientError);
    // NETWORK_ERROR, not a code of its own: the engine already knows that a
    // transport failure stops the drain and is retried later with the same
    // idempotency key, which is exactly what a timeout needs.
    expect((thrown as ApiClientError).code).toBe('NETWORK_ERROR');
  });

  it('abandons a response whose body stalls after the headers arrived', async () => {
    const doFetch = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((resolve) => {
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"success":true,'));
              init?.signal?.addEventListener('abort', () => {
                controller.error(new DOMException('The operation was aborted.', 'AbortError'));
              });
            },
          });
          resolve(new Response(body, { status: 200 }));
        }),
    );
    const client = new ApiClient({
      baseUrl: 'https://api.test/api/v1',
      getAccessToken: () => 'test-token',
      fetch: doFetch as typeof globalThis.fetch,
      timeoutMs: 20,
    });

    const thrown = await listTickets(client).then(
      () => null,
      (error: unknown) => error,
    );

    // A body cut off by the deadline is the network's failure, not a server
    // that answered with nonsense.
    expect((thrown as ApiClientError).code).toBe('NETWORK_ERROR');
  });

  it('is derived per purpose, leaving the original client without one', async () => {
    const doFetch = hangingFetch();
    const base = new ApiClient({
      baseUrl: 'https://api.test/api/v1',
      getAccessToken: () => 'test-token',
      fetch: doFetch as typeof globalThis.fetch,
    });
    const bounded = base.withTimeout(20);

    await expect(listTickets(bounded)).rejects.toMatchObject({ code: 'NETWORK_ERROR' });

    // The original has no deadline of its own: its request is still waiting
    // when the bounded one has long given up.
    let settled = false;
    void listTickets(base).then(
      () => (settled = true),
      () => (settled = true),
    );
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(settled).toBe(false);
  });

  it('still honours a caller that aborts before the deadline', async () => {
    const doFetch = hangingFetch();
    const client = new ApiClient({
      baseUrl: 'https://api.test/api/v1',
      getAccessToken: () => 'test-token',
      fetch: doFetch as typeof globalThis.fetch,
      timeoutMs: 60_000,
    });
    const controller = new AbortController();

    const pending = client.get('/tickets', { signal: controller.signal });
    controller.abort();

    await expect(pending).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  });

  it('clears its timer once an answer arrives', async () => {
    vi.useFakeTimers();
    try {
      const doFetch = vi
        .fn()
        .mockResolvedValue(
          jsonResponse(200, { success: true, data: { items: [] }, meta: { request_id: 'r1' } }),
        );
      const client = new ApiClient({
        baseUrl: 'https://api.test/api/v1',
        getAccessToken: () => 'test-token',
        fetch: doFetch as typeof globalThis.fetch,
        timeoutMs: 30_000,
      });

      await listTickets(client);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('whose token it is', () => {
  function jwt(payload: unknown): string {
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}.signature`;
  }

  it('reads the subject a Supabase access token was issued to', () => {
    expect(
      accessTokenSubject(jwt({ sub: '0b3f0e1c-1111-4222-8333-444455556666', role: 'x' })),
    ).toBe('0b3f0e1c-1111-4222-8333-444455556666');
    // Hebrew in another claim, so the payload is not plain ASCII.
    expect(accessTokenSubject(jwt({ sub: 'abc', name: 'טכנאי' }))).toBe('abc');
  });

  it('answers null for anything that is not a readable token', () => {
    for (const token of ['', 'not-a-jwt', 'a.b', 'a.!!!.c', jwt({}), jwt({ sub: 42 }), jwt('x')]) {
      expect(accessTokenSubject(token), token).toBeNull();
    }
  });

  it('sends the token only while the guard accepts it', async () => {
    let token: string | null = 'token-a';
    const doFetch = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(
          jsonResponse(200, { success: true, data: { items: [] }, meta: { request_id: 'r1' } }),
        ),
      );
    const guarded = new ApiClient({
      baseUrl: 'https://api.test/api/v1',
      getAccessToken: () => token,
      fetch: doFetch as typeof globalThis.fetch,
    }).withTokenGuard((candidate) => candidate === 'token-a');

    await listTickets(guarded);
    token = 'token-b';
    await listTickets(guarded);

    const sent = doFetch.mock.calls.map(
      ([, init]) =>
        (init as RequestInit & { headers: Record<string, string> }).headers['Authorization'],
    );
    expect(sent).toEqual(['Bearer token-a', undefined]);
  });
});
