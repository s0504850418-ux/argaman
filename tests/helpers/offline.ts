import { randomUUID } from 'node:crypto';

import { ApiClient, accessTokenSubject } from '@argaman/api-client';
import { SyncEngine, createMemoryStore } from '@argaman/offline-core';
import type { LocalStore } from '@argaman/offline-core';

import type { TestApi } from './api.ts';

/**
 * A sync engine wired to the real API.
 *
 * `fetch` is replaced by a function that hands the request straight to the same
 * router the Edge Function runs, over the same real PostgreSQL. Nothing about
 * the server is simulated: the permission matrix, the state machines, the
 * idempotency table and the version columns are all the production ones. What
 * is absent is a socket, which is not a thing OFFLINE_SYNC_SPEC.md §9 asks any
 * question about.
 *
 * The two things that are substituted are stated plainly:
 *
 *   * the local store is in memory rather than SQLCipher, because the
 *     algorithm is what section 9 asks to be tested and SQLite's durability is
 *     SQLite's to guarantee;
 *   * connectivity is simulated by a switch, which is the only way to write
 *     "airplane mode mid-workflow" as a test at all — and, for the cases a
 *     switch cannot express, by a fault rule that drops a request, drops the
 *     answer after the server committed, or stalls the connection.
 */

/**
 * What the network does to one request, beyond being off.
 *
 * Airplane mode is the easy case: nothing leaves. These are the ones where the
 * device cannot tell what happened, which is where a duplicate or a lost change
 * would come from:
 *
 *   * `drop_request` — the request never reaches the server (a dead socket).
 *   * `drop_response` — the server received it, ran it and **committed**; the
 *     answer never arrived. The device sees the same error as `drop_request`.
 *   * `hang` — no answer at all, until the client abandons the request through
 *     its AbortSignal. Without a deadline on the client, this never settles.
 *   * `hang_after_commit` — the server committed, then the connection stalled.
 */
export type NetworkFault = 'drop_request' | 'drop_response' | 'hang' | 'hang_after_commit';

/** Decides the fault for one request; null lets it through untouched. */
export type FaultRule = (request: {
  method: string;
  path: string;
  body: unknown;
}) => NetworkFault | null;

export interface OfflineHarness {
  engine: SyncEngine;
  store: LocalStore;
  api: ApiClient;
  /** Turns the network off and on, for the airplane-mode scenarios. */
  setOnline: (online: boolean) => void;
  /** Applies a fault rule to every request from now on; null removes it. */
  setFault: (rule: FaultRule | null) => void;
  /** Every fault that fired, in order, with the request it hit. */
  faults: { method: string; path: string; fault: NetworkFault }[];
  /** What the engine logged (§5: conflicts are logged, not only resolved). */
  logs: Record<string, unknown>[];
  /** Replaces the signed-in identity, or removes it entirely. */
  setActor: (authUserId: string | null) => void;
  /** Requests that actually reached the router. */
  requests: { method: string; path: string }[];
  /** Moves the engine's clock, so backoff and retention can be stepped through. */
  setNow: (now: Date) => void;
  now: () => Date;
}

export function createOfflineHarness(
  testApi: TestApi,
  options: {
    as: string;
    now?: Date;
    /**
     * The local store the engine keeps its queue in. Memory by default; a
     * test that needs the queue to outlive the engine — a killed app, the
     * app's own SQLite store — passes its own.
     */
    store?: LocalStore;
    /** A deadline on every request, as the app gives its sync engine. */
    timeoutMs?: number;
    /**
     * The access token the client sends: the auth user id itself (the
     * default), or an unsigned JWT carrying it as `sub` — the shape of a
     * phone's Supabase session, which the app's own sync client reads through
     * its token guard (`accessTokenSubject`). The router is handed the id
     * either way. Only a token the harness minted is unwrapped: a real one —
     * a session a test revokes, say — reaches the router as it is.
     */
    token?: 'user-id' | 'jwt';
  },
): OfflineHarness {
  let online = true;
  let actor: string | null = options.as;
  let clock = options.now ?? new Date();
  let faultRule: FaultRule | null = null;
  const requests: { method: string; path: string }[] = [];
  const faults: { method: string; path: string; fault: NetworkFault }[] = [];

  /** Never settles, except by the caller abandoning it — as a stalled socket. */
  const stall = (signal: AbortSignal | null | undefined): Promise<never> =>
    new Promise((_resolve, reject) => {
      const abandon = () => {
        reject(new DOMException('The operation was aborted.', 'AbortError'));
      };
      if (signal?.aborted === true) abandon();
      else signal?.addEventListener('abort', abandon);
    });

  const fetchThroughRouter: typeof globalThis.fetch = async (input, init) => {
    if (!online) {
      // What the platform throws with no connectivity. The client turns it
      // into NETWORK_ERROR, which is what the engine branches on.
      throw new TypeError('Network request failed');
    }

    // The client always passes a string URL and a string body. Narrowing to
    // that rather than stringifying keeps the assumption checked instead of
    // silently turning a Request object into "[object Object]".
    if (typeof input !== 'string') {
      throw new TypeError('the offline harness expects a string URL');
    }
    const url = new URL(input);
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    const path = `${url.pathname.replace(/^\/api\/v1/, '')}${url.search}`;
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;

    const fault = faultRule?.({ method, path, body }) ?? null;
    if (fault !== null) faults.push({ method, path, fault });
    if (fault === 'drop_request') throw new TypeError('Network request failed');
    if (fault === 'hang') return stall(init?.signal);

    requests.push({ method, path: url.pathname });

    const authorization = headers.get('Authorization');
    const bearer =
      authorization?.startsWith('Bearer ') === true ? authorization.slice('Bearer '.length) : null;
    const asUser =
      bearer === null || options.token !== 'jwt' ? bearer : (accessTokenSubject(bearer) ?? bearer);

    const idempotencyKey = headers.get('Idempotency-Key');

    const call =
      method === 'GET'
        ? await testApi.get(path, { as: asUser, now: clock })
        : method === 'PATCH'
          ? await testApi.patch(path, body, { as: asUser, idempotencyKey, now: clock })
          : await testApi.post(path, body, { as: asUser, idempotencyKey, now: clock });

    // The server has run the request and committed whatever it committed.
    // From here on the device may simply never hear about it.
    if (fault === 'drop_response') throw new TypeError('Network request failed');
    if (fault === 'hang_after_commit') return stall(init?.signal);

    return new Response(JSON.stringify(call.body), {
      status: call.status,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const api = new ApiClient({
    baseUrl: 'https://argaman.test/api/v1',
    getAccessToken: () =>
      actor === null || options.token !== 'jwt' ? actor : unsignedJwt({ sub: actor }),
    fetch: fetchThroughRouter,
    newIdempotencyKey: () => randomUUID(),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  });

  const store = options.store ?? createMemoryStore();
  const logs: Record<string, unknown>[] = [];

  const engine = new SyncEngine({
    store,
    api,
    now: () => clock,
    newId: () => randomUUID(),
    // No jitter, so a delay can be asserted exactly.
    random: () => 0,
    log: (entry) => logs.push(entry),
  });

  return {
    engine,
    store,
    api,
    requests,
    setOnline: (value) => {
      online = value;
    },
    setFault: (rule) => {
      faultRule = rule;
    },
    faults,
    logs,
    setActor: (value) => {
      actor = value;
    },
    setNow: (value) => {
      clock = value;
    },
    now: () => clock,
  };
}

/** A JWT with no signature: the router never verifies one, the app only reads its subject. */
function unsignedJwt(payload: Record<string, unknown>): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'none', typ: 'JWT' })}.${part(payload)}.`;
}
