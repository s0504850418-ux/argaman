import { randomUUID } from 'node:crypto';

import { ApiClient } from '@argaman/api-client';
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
 *     "airplane mode mid-workflow" as a test at all.
 */

export interface OfflineHarness {
  engine: SyncEngine;
  store: LocalStore;
  api: ApiClient;
  /** Turns the network off and on, for the airplane-mode scenarios. */
  setOnline: (online: boolean) => void;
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
  options: { as: string; now?: Date },
): OfflineHarness {
  let online = true;
  let actor: string | null = options.as;
  let clock = options.now ?? new Date();
  const requests: { method: string; path: string }[] = [];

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
    requests.push({ method, path: url.pathname });

    const authorization = headers.get('Authorization');
    const asUser =
      authorization?.startsWith('Bearer ') === true ? authorization.slice('Bearer '.length) : null;

    const idempotencyKey = headers.get('Idempotency-Key');
    const path = `${url.pathname.replace(/^\/api\/v1/, '')}${url.search}`;
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;

    const call =
      method === 'GET'
        ? await testApi.get(path, { as: asUser, now: clock })
        : method === 'PATCH'
          ? await testApi.patch(path, body, { as: asUser, idempotencyKey, now: clock })
          : await testApi.post(path, body, { as: asUser, idempotencyKey, now: clock });

    return new Response(JSON.stringify(call.body), {
      status: call.status,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const api = new ApiClient({
    baseUrl: 'https://argaman.test/api/v1',
    getAccessToken: () => actor,
    fetch: fetchThroughRouter,
    newIdempotencyKey: () => randomUUID(),
  });

  const store = createMemoryStore();

  const engine = new SyncEngine({
    store,
    api,
    now: () => clock,
    newId: () => randomUUID(),
    // No jitter, so a delay can be asserted exactly.
    random: () => 0,
  });

  return {
    engine,
    store,
    api,
    requests,
    setOnline: (value) => {
      online = value;
    },
    setActor: (value) => {
      actor = value;
    },
    setNow: (value) => {
      clock = value;
    },
    now: () => clock,
  };
}
