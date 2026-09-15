import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isAuthRetryableFetchError } from '@supabase/supabase-js';
import type { AuthChangeEvent, Session } from '@supabase/supabase-js';

import { ApiClient, ApiClientError, getMe } from '@argaman/api-client';
import type { CurrentActor } from '@argaman/api-client';

import {
  accessTokenFor,
  authEventEffect,
  authStorageKeyFor,
  mobileAuthOptions,
  readPersistedSession,
  resolveLaunchIdentity,
  restoreSession,
  signOutOfDevice,
  transientRefreshFailureFetch,
} from '../../packages/mobile-core/src/auth-restore.ts';
import {
  classifyMeFailure,
  createBootstrapStore,
} from '../../packages/mobile-core/src/bootstrap.ts';
import type { BootstrapStore, FieldBootstrap } from '../../packages/mobile-core/src/bootstrap.ts';
import {
  createChunkedStore,
  createMemoryStore,
} from '../../packages/mobile-core/src/chunked-storage.ts';
import type { KeyValueStore } from '../../packages/mobile-core/src/chunked-storage.ts';
import {
  FAKE_STORAGE_KEY,
  FAKE_SUPABASE_URL,
  FakeGoTrue,
  appSupabaseClient,
} from '../helpers/fake-gotrue.ts';
import type { FakeUser } from '../helpers/fake-gotrue.ts';

/**
 * QA finding D1: a technician who signed in yesterday opens the app in a
 * basement this morning. The access token expired overnight; the refresh token
 * is good; there is no network.
 *
 * These tests do not describe that scenario to a pure function. They build it:
 * the **real supabase-js client**, configured with the app's own auth options,
 * over the chunked store the app persists into, with a stored session whose
 * access token has expired and a network that is switched off. The auth server
 * on the other end is a model (`tests/helpers/fake-gotrue.ts`) that answers the
 * way Supabase documents; what is proven is what supabase-js and our code do
 * with those answers.
 *
 * The clock is faked, and the library's own retry loop is advanced through
 * rather than skipped: supabase-js retries a network-failed refresh with
 * backoff for about 25 seconds, and every call below that meets an offline
 * network goes through all of it.
 *
 * What still needs a handset: the React provider carrying out these decisions
 * (it cannot render in Node), `expo-secure-store` itself, NetInfo's idea of
 * reachability, and the operating system suspending the refresh timer in the
 * background.
 */

const TECHNICIAN: FakeUser = { id: 'auth-technician', email: 'tech@example.test' };
const SENIOR: FakeUser = { id: 'auth-senior', email: 'senior@example.test' };
const OFFICE: FakeUser = { id: 'auth-office', email: 'office@example.test' };

const STORAGE_KEY = FAKE_STORAGE_KEY;

interface Device {
  server: FakeGoTrue;
  storage: KeyValueStore;
  client: ReturnType<typeof appSupabaseClient>;
  bootstrap: BootstrapStore;
}

function recordFor(user: FakeUser, role: 'technician' | 'senior_technician'): FieldBootstrap {
  return {
    version: 1,
    auth_user_id: user.id,
    employee_id: `employee-${role}`,
    full_name: 'עובד שטח',
    role,
    confirmed_at: '2026-09-13T18:00:00Z',
  };
}

function employee(role: CurrentActor['role'], id: string): CurrentActor {
  return {
    actor_type: 'employee',
    id,
    full_name: 'עובד שטח',
    role,
    all_sites: role !== 'technician',
    site_ids: [],
    customer_id: null,
    customer_name: null,
  } as CurrentActor;
}

/**
 * A phone as it is found on launch: something in storage, a field record or
 * none, and a fresh client. Storage is seeded before the client exists, because
 * the client reads it while initialising — exactly as on a cold start.
 */
async function launchDevice(
  server: FakeGoTrue,
  stored: object | null,
  record: FieldBootstrap | null,
): Promise<Device> {
  const storage = createChunkedStore(createMemoryStore());
  if (stored !== null) await storage.setItem(STORAGE_KEY, JSON.stringify(stored));

  const bootstrap = createBootstrapStore(createMemoryStore());
  if (record !== null) await bootstrap.write(record);

  return { server, storage, client: appSupabaseClient(storage, server), bootstrap };
}

const neverAsked = () => Promise.reject(new Error('GET /me must not be called here'));

/** Runs a promise to completion, advancing the fake clock through any backoff it sleeps in. */
async function settle<T>(promise: Promise<T>): Promise<T> {
  let done = false;
  void promise.then(
    () => {
      done = true;
    },
    () => {
      done = true;
    },
  );
  while (!done) await vi.advanceTimersByTimeAsync(500);
  return promise;
}

const settleLaunch = (input: Parameters<typeof resolveLaunchIdentity>[0]) =>
  settle(resolveLaunchIdentity(input));

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-09-14T06:00:00Z') });
  // supabase-js logs every failed refresh to the console. Those failures are
  // the scenario under test, not news.
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the app auth options', () => {
  it('name the storage key supabase-js would have chosen, so nothing already stored is lost', () => {
    expect(authStorageKeyFor(FAKE_SUPABASE_URL)).toBe('sb-argaman-test-auth-token');
    const options = mobileAuthOptions(createMemoryStore(), STORAGE_KEY);
    expect(options).toMatchObject({
      storageKey: STORAGE_KEY,
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
    });
  });
});

describe('the defect, reproduced against the real supabase-js client', () => {
  it('reports no session and fires INITIAL_SESSION with null while the session is still stored', async () => {
    const server = new FakeGoTrue();
    const device = await launchDevice(server, server.signInExpired(TECHNICIAN), null);
    server.online = false;

    const events: [AuthChangeEvent, Session | null][] = [];
    device.client.auth.onAuthStateChange((event, session) => {
      events.push([event, session]);
    });

    const { data, error } = await settle(device.client.auth.getSession());
    expect(data.session).toBeNull();
    expect(isAuthRetryableFetchError(error)).toBe(true);

    await vi.waitFor(() => expect(events.length).toBeGreaterThan(0));
    expect(events[0]).toEqual(['INITIAL_SESSION', null]);

    // The library kept it. The provider used to read the null above as a
    // sign-out, clear the field record, and show the sign-in form.
    expect(await readPersistedSession(device.storage, STORAGE_KEY)).not.toBeNull();
    expect(authEventEffect('INITIAL_SESSION', null)).toBe('ignore');
  });
});

describe('a cold start with an expired token and no network', () => {
  for (const [user, role] of [
    [TECHNICIAN, 'technician'],
    [SENIOR, 'senior_technician'],
  ] as const) {
    it(`opens the field surface for a ${role}, with no password and no request`, async () => {
      const server = new FakeGoTrue();
      const device = await launchDevice(server, server.signInExpired(user), recordFor(user, role));
      server.online = false;

      const restored = await settle(
        restoreSession(device.client.auth, device.storage, STORAGE_KEY),
      );
      expect(restored).toEqual({ kind: 'refresh_pending', authUserId: user.id });

      const fetchMe = vi.fn(neverAsked);
      const result = await settleLaunch({
        auth: device.client.auth,
        storage: device.storage,
        storageKey: STORAGE_KEY,
        bootstrap: device.bootstrap,
        session: null,
        authUserId: user.id,
        isReachable: () => Promise.resolve(false),
        fetchMe,
        now: new Date(),
      });

      expect(result.kind).toBe('identity');
      if (result.kind === 'identity') {
        expect(result.outcome.kind).toBe('cached');
        if (result.outcome.kind === 'cached') expect(result.outcome.actor.role).toBe(role);
      }
      expect(fetchMe).not.toHaveBeenCalled();

      // The record and the stored session are both still there for tomorrow.
      expect(await device.bootstrap.read()).toEqual(recordFor(user, role));
      expect(await readPersistedSession(device.storage, STORAGE_KEY)).not.toBeNull();
    });
  }

  it('treats the auth server’s own outage the same way, and still sends no request', async () => {
    // The radio reports a network, the API may even be up, but the refresh
    // gets a 503. Sending GET /me with no token would earn a 401, and a 401 is
    // a revocation: the technician would be signed out and wiped.
    const server = new FakeGoTrue();
    const device = await launchDevice(
      server,
      server.signInExpired(TECHNICIAN),
      recordFor(TECHNICIAN, 'technician'),
    );
    server.outage = true;

    const fetchMe = vi.fn(neverAsked);
    const result = await settleLaunch({
      auth: device.client.auth,
      storage: device.storage,
      storageKey: STORAGE_KEY,
      bootstrap: device.bootstrap,
      session: null,
      authUserId: TECHNICIAN.id,
      isReachable: () => Promise.resolve(true),
      fetchMe,
      now: new Date(),
    });

    expect(result.kind === 'identity' && result.outcome.kind).toBe('cached');
    expect(fetchMe).not.toHaveBeenCalled();
    expect(await device.bootstrap.read()).not.toBeNull();
  });

  it('reports a token it could not refresh as a network failure, and never reaches the API', async () => {
    const server = new FakeGoTrue();
    const device = await launchDevice(server, server.signInExpired(TECHNICIAN), null);
    server.online = false;

    const thrown = await settle(
      accessTokenFor(device.client.auth).catch((error: unknown) => error),
    );
    expect(thrown).toBeInstanceOf(ApiClientError);
    expect((thrown as ApiClientError).code).toBe('NETWORK_ERROR');
    expect(classifyMeFailure(thrown)).toBe('offline');

    // And through the real API client: the request is never sent.
    const apiFetch = vi.fn(() => Promise.resolve(new Response('{}', { status: 401 })));
    const api = new ApiClient({
      baseUrl: 'https://api.example.test/api/v1',
      getAccessToken: () => accessTokenFor(device.client.auth),
      fetch: apiFetch,
    });
    await expect(settle(getMe(api))).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('does not even attempt the refresh when the radio says there is no network', async () => {
    const server = new FakeGoTrue();
    const device = await launchDevice(
      server,
      server.signInExpired(TECHNICIAN),
      recordFor(TECHNICIAN, 'technician'),
    );
    server.online = false;
    const before = server.requests.length;

    const restored = await restoreSession(device.client.auth, device.storage, STORAGE_KEY, {
      isReachable: () => Promise.resolve(false),
    });

    // Immediate, and not a single request: no 25-second backoff on a cold
    // start, and no answer from any server that could have been a refusal.
    expect(restored).toEqual({ kind: 'refresh_pending', authUserId: TECHNICIAN.id });
    expect(server.requests.length).toBe(before);
  });

  it('still asks the library when the stored token is valid, whatever the radio says', async () => {
    const server = new FakeGoTrue();
    const device = await launchDevice(server, server.signIn(TECHNICIAN), null);
    server.online = false;

    const restored = await settle(
      restoreSession(device.client.auth, device.storage, STORAGE_KEY, {
        isReachable: () => Promise.resolve(false),
      }),
    );
    expect(restored.kind).toBe('active');
  });

  it('opens nothing for a phone that was never signed in', async () => {
    const server = new FakeGoTrue();
    const device = await launchDevice(server, null, null);
    server.online = false;

    expect(await settle(restoreSession(device.client.auth, device.storage, STORAGE_KEY))).toEqual({
      kind: 'signed_out',
    });
  });

  it('does not let a signed-in office user into the field surface offline', async () => {
    const server = new FakeGoTrue();
    const device = await launchDevice(server, server.signInExpired(OFFICE), null);
    server.online = false;

    const result = await settleLaunch({
      auth: device.client.auth,
      storage: device.storage,
      storageKey: STORAGE_KEY,
      bootstrap: device.bootstrap,
      session: null,
      authUserId: OFFICE.id,
      isReachable: () => Promise.resolve(false),
      fetchMe: neverAsked,
      now: new Date(),
    });

    expect(result).toMatchObject({
      kind: 'identity',
      outcome: { kind: 'unresolved', reason: 'offline_without_bootstrap' },
    });
  });
});

describe('a transient failure of the refresh is never a sign-out (low finding 10)', () => {
  const TRANSIENT: { status: number; html?: boolean; note: string }[] = [
    { status: 500, note: 'already retryable in supabase-js' },
    { status: 500, html: true, note: 'a proxy’s error page, no JSON' },
    { status: 502, note: 'already retryable in supabase-js' },
    { status: 504, note: 'already retryable in supabase-js' },
    { status: 507, note: 'a 5xx supabase-js does not list' },
    { status: 511, html: true, note: 'a captive network, HTML' },
    { status: 429, note: 'the auth rate limiter' },
    { status: 408, note: 'a proxy timing the request out' },
  ];

  for (const { status, html, note } of TRANSIENT) {
    it(`keeps the technician signed in through a ${String(status)}${html === true ? ' (HTML)' : ''} — ${note}`, async () => {
      const server = new FakeGoTrue();
      const device = await launchDevice(
        server,
        server.signInExpired(TECHNICIAN),
        recordFor(TECHNICIAN, 'technician'),
      );
      server.outage = true;
      server.outageStatus = status;
      server.outageHtml = html === true;

      const restored = await settle(
        restoreSession(device.client.auth, device.storage, STORAGE_KEY),
      );
      expect(restored).toEqual({ kind: 'refresh_pending', authUserId: TECHNICIAN.id });
      expect(await readPersistedSession(device.storage, STORAGE_KEY)).not.toBeNull();

      const fetchMe = vi.fn(neverAsked);
      const result = await settleLaunch({
        auth: device.client.auth,
        storage: device.storage,
        storageKey: STORAGE_KEY,
        bootstrap: device.bootstrap,
        session: null,
        authUserId: TECHNICIAN.id,
        isReachable: () => Promise.resolve(true),
        fetchMe,
        now: new Date(),
      });
      expect(result.kind === 'identity' && result.outcome.kind).toBe('cached');
      expect(fetchMe).not.toHaveBeenCalled();
      expect(await device.bootstrap.read()).not.toBeNull();

      // And when the auth server recovers — after supabase-js's own cooldown on a
      // failed refresh — the same session refreshes.
      server.outage = false;
      await vi.advanceTimersByTimeAsync(60_000);
      const recovered = await settle(
        restoreSession(device.client.auth, device.storage, STORAGE_KEY),
      );
      expect(recovered.kind).toBe('active');
    });
  }

  it('is needed: supabase-js on its own deletes the session on a 429', async () => {
    const server = new FakeGoTrue();
    const storage = createChunkedStore(createMemoryStore());
    await storage.setItem(STORAGE_KEY, JSON.stringify(server.signInExpired(TECHNICIAN)));
    const bare = appSupabaseClient(storage, server, { normalizeTransientRefresh: false });
    server.outage = true;
    server.outageStatus = 429;

    expect(await settle(restoreSession(bare.auth, storage, STORAGE_KEY))).toEqual({
      kind: 'signed_out',
    });
    expect(await readPersistedSession(storage, STORAGE_KEY)).toBeNull();
  });

  it('rewrites nothing but a refresh, and never a refusal', async () => {
    const seen: Response[] = [];
    const wrapped = transientRefreshFailureFetch((input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const status = url.includes('status=') ? Number(url.split('status=')[1]) : 200;
      const response = new Response('{}', { status });
      seen.push(response);
      return Promise.resolve(response);
    });
    const refresh = (status: number) =>
      wrapped(
        `${FAKE_SUPABASE_URL}/auth/v1/token?grant_type=refresh_token&status=${String(status)}`,
      );

    expect((await refresh(429)).status).toBe(503);
    expect((await refresh(429)).headers.get('X-Argaman-Original-Status')).toBe('429');
    expect((await refresh(400)).status).toBe(400);
    expect((await refresh(401)).status).toBe(401);
    expect((await refresh(403)).status).toBe(403);
    expect((await refresh(503)).status).toBe(503);
    expect((await refresh(200)).status).toBe(200);
    // A password sign-in rate-limited is a refusal the form shows, not an outage.
    expect(
      (await wrapped(`${FAKE_SUPABASE_URL}/auth/v1/token?grant_type=password&status=429`)).status,
    ).toBe(429);
    expect((await wrapped(`${FAKE_SUPABASE_URL}/auth/v1/user?status=429`)).status).toBe(429);
    expect(seen).toHaveLength(9);
  });
});

describe('a refusal is never offline', () => {
  it('ends a session whose refresh token the server revoked, and clears the record', async () => {
    const server = new FakeGoTrue();
    const device = await launchDevice(
      server,
      server.signInExpired(TECHNICIAN),
      recordFor(TECHNICIAN, 'technician'),
    );
    server.revokeAll(TECHNICIAN.id);

    expect(await settle(restoreSession(device.client.auth, device.storage, STORAGE_KEY))).toEqual({
      kind: 'signed_out',
    });
    // The library removed it on the 400; nothing here kept it.
    expect(await readPersistedSession(device.storage, STORAGE_KEY)).toBeNull();

    const result = await settleLaunch({
      auth: device.client.auth,
      storage: device.storage,
      storageKey: STORAGE_KEY,
      bootstrap: device.bootstrap,
      session: null,
      authUserId: TECHNICIAN.id,
      isReachable: () => Promise.resolve(true),
      fetchMe: neverAsked,
      now: new Date(),
    });
    expect(result).toEqual({ kind: 'signed_out' });
    expect(await device.bootstrap.read()).toBeNull();
  });

  it('ends a session whose account was banned (403), and clears the record', async () => {
    const server = new FakeGoTrue();
    const device = await launchDevice(
      server,
      server.signInExpired(TECHNICIAN),
      recordFor(TECHNICIAN, 'technician'),
    );
    server.ban(TECHNICIAN.id);

    const result = await settleLaunch({
      auth: device.client.auth,
      storage: device.storage,
      storageKey: STORAGE_KEY,
      bootstrap: device.bootstrap,
      session: null,
      authUserId: TECHNICIAN.id,
      isReachable: () => Promise.resolve(true),
      fetchMe: neverAsked,
      now: new Date(),
    });

    expect(result).toEqual({ kind: 'signed_out' });
    expect(await device.bootstrap.read()).toBeNull();
    expect(await readPersistedSession(device.storage, STORAGE_KEY)).toBeNull();
  });

  it('signs out when the API refuses a usable session (401 or disabled), whatever is cached', async () => {
    for (const refusal of [
      new ApiClientError('UNAUTHENTICATED', 'x', { status: 401 }),
      new ApiClientError('ACCOUNT_DISABLED', 'x', { status: 403 }),
    ]) {
      const server = new FakeGoTrue();
      const device = await launchDevice(
        server,
        server.signIn(TECHNICIAN),
        recordFor(TECHNICIAN, 'technician'),
      );
      const { data } = await settle(device.client.auth.getSession());
      expect(data.session).not.toBeNull();

      const result = await settleLaunch({
        auth: device.client.auth,
        storage: device.storage,
        storageKey: STORAGE_KEY,
        bootstrap: device.bootstrap,
        session: data.session,
        authUserId: TECHNICIAN.id,
        isReachable: () => Promise.resolve(true),
        fetchMe: () => Promise.reject(refusal),
        now: new Date(),
      });

      expect(result).toEqual({
        kind: 'identity',
        outcome: { kind: 'sign_out', reason: 'revoked' },
      });
    }
  });
});

describe('when the network comes back during the same launch', () => {
  it('refreshes, adopts the session, and then asks the server who this is', async () => {
    const server = new FakeGoTrue();
    const device = await launchDevice(
      server,
      server.signInExpired(TECHNICIAN),
      recordFor(TECHNICIAN, 'technician'),
    );
    server.online = false;

    expect(
      await settle(restoreSession(device.client.auth, device.storage, STORAGE_KEY)),
    ).toMatchObject({
      kind: 'refresh_pending',
    });

    // Past supabase-js's own cooldown on a failed refresh.
    server.online = true;
    vi.setSystemTime(new Date('2026-09-14T06:02:00Z'));

    const first = await settleLaunch({
      auth: device.client.auth,
      storage: device.storage,
      storageKey: STORAGE_KEY,
      bootstrap: device.bootstrap,
      session: null,
      authUserId: TECHNICIAN.id,
      isReachable: () => Promise.resolve(true),
      fetchMe: neverAsked,
      now: new Date(),
    });
    expect(first.kind).toBe('session_restored');
    if (first.kind !== 'session_restored') return;

    const confirmedAt = new Date();
    const second = await settleLaunch({
      auth: device.client.auth,
      storage: device.storage,
      storageKey: STORAGE_KEY,
      bootstrap: device.bootstrap,
      session: first.session,
      authUserId: TECHNICIAN.id,
      isReachable: () => Promise.resolve(true),
      fetchMe: () => Promise.resolve(employee('technician', 'employee-technician')),
      now: confirmedAt,
    });

    expect(second).toMatchObject({ kind: 'identity', outcome: { kind: 'online' } });
    expect((await device.bootstrap.read())?.confirmed_at).toBe(confirmedAt.toISOString());
  });
});

describe('signing out with no network', () => {
  it('leaves no session on the device, although supabase-js alone would', async () => {
    const server = new FakeGoTrue();
    const alone = await launchDevice(server, server.signInExpired(TECHNICIAN), null);
    server.online = false;

    await settle(alone.client.auth.signOut({ scope: 'local' }));
    // The library could not load the session, so it did not remove it.
    expect(await readPersistedSession(alone.storage, STORAGE_KEY)).not.toBeNull();

    const device = await launchDevice(server, server.signInExpired(TECHNICIAN), null);
    await settle(signOutOfDevice(device.client.auth, device.storage, STORAGE_KEY, 'local'));
    expect(await device.storage.getItem(STORAGE_KEY)).toBeNull();
    expect(await settle(restoreSession(device.client.auth, device.storage, STORAGE_KEY))).toEqual({
      kind: 'signed_out',
    });
  });
});

describe('what the provider does with each auth event', () => {
  it('adopts any session, ends on a removal, and ignores only the initial null', () => {
    const session = { user: { id: 'x' } } as Session;
    expect(authEventEffect('SIGNED_IN', session)).toBe('adopt');
    expect(authEventEffect('TOKEN_REFRESHED', session)).toBe('adopt');
    expect(authEventEffect('INITIAL_SESSION', session)).toBe('adopt');
    expect(authEventEffect('SIGNED_OUT', null)).toBe('end');
    expect(authEventEffect('INITIAL_SESSION', null)).toBe('ignore');
  });
});
