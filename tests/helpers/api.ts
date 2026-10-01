import { randomUUID } from 'node:crypto';

import type { Pool, PoolClient } from 'pg';

import { ApiClient } from '@argaman/api-client';
import {
  Router,
  allRoutes,
  assuranceFromAccessToken,
  bearerTokenOf,
  createDispatchKicker,
  dispatchNotifications,
} from '@argaman/server-core';
import type {
  Database,
  IdentityPort,
  NotificationAdapters,
  NotificationDeliveryMode,
  SqlExecutor,
  StoragePort,
  VerifiedCaller,
} from '@argaman/server-core';
import { routePathFromFunctionPath } from '@argaman/shared-types';
import type { MfaRole } from '@argaman/shared-types';

/**
 * The real API, wired to the real database.
 *
 * The integration suite exercises the same router, the same handlers and the
 * same SQL that production runs; only two things are substituted, and both for
 * a stated reason:
 *
 *   * the pg driver stands in for the Deno one, because the service layer is
 *     written against a database port precisely so it can run in both;
 *   * authentication resolves a header to an auth user id instead of verifying
 *     a JWT signature, because verifying Supabase's signature would test
 *     Supabase, not this system. Everything downstream of identity — actor
 *     resolution, tenant scoping, the matrix, RLS — is entirely real.
 *
 * There is no mock backend and no mocked business logic anywhere in this file.
 */

/** Adapts node-postgres to the database port the service layer is written against. */
export function pgDatabase(pool: Pool): Database {
  const executor = (client: Pool | PoolClient): SqlExecutor => ({
    query: async <TRow>(text: string, params?: readonly unknown[]) => {
      // The driver constrains rows to its own QueryResultRow; the port is
      // deliberately looser so it can also be satisfied by the Deno driver.
      const result = await client.query<Record<string, unknown>>(text, params as unknown[]);
      return result.rows as TRow[];
    },
  });

  return {
    ...executor(pool),
    transaction: async <T>(work: (tx: SqlExecutor) => Promise<T>): Promise<T> => {
      const client = await pool.connect();
      try {
        await client.query('begin');
        const outcome = await work(executor(client));
        await client.query('commit');
        return outcome;
      } catch (error) {
        await client.query('rollback').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
  };
}

/**
 * The object store, recorded rather than contacted.
 *
 * This is the one substitution in the suite that is not backed by the real
 * thing, and the reason is worth stating plainly: Supabase Storage cannot be
 * run on a machine without Docker, and there is no offline stand-in for its
 * URL signing.
 *
 * What that costs, and what it does not: every decision this system makes
 * about an attachment is still exercised for real — the permission matrix, the
 * ticket lookup, the upload state, the storage key derived server-side, and
 * the refusal to link to bytes that never arrived. What is not exercised is
 * whether Supabase produces a working URL from a key, which is Supabase's
 * behaviour rather than this system's.
 *
 * The recorder makes the keys assertable, so a handler that signed the wrong
 * object still fails here.
 */
export interface RecordedStorage extends StoragePort {
  uploads: { bucket: string; key: string; contentType: string }[];
  downloads: { bucket: string; key: string; expiresInSeconds: number }[];
  /**
   * The bytes an object holds.
   *
   * Written by a test standing in for the client that would have uploaded
   * them, so a parse step has something real to read. The signing is
   * recorded; the bytes are genuine.
   */
  objects: Map<string, Uint8Array>;
}

export function recordingStorage(): RecordedStorage {
  const uploads: { bucket: string; key: string; contentType: string }[] = [];
  const downloads: { bucket: string; key: string; expiresInSeconds: number }[] = [];
  const objects = new Map<string, Uint8Array>();

  return {
    uploads,
    downloads,
    objects,
    createSignedUploadUrl: (bucket, key, contentType) => {
      uploads.push({ bucket, key, contentType });
      return Promise.resolve({
        url: `https://storage.test/upload/${bucket}/${key}`,
        token: `token-for-${key}`,
      });
    },
    createSignedDownloadUrl: (bucket, key, expiresInSeconds) => {
      downloads.push({ bucket, key, expiresInSeconds });
      return Promise.resolve(
        `https://storage.test/download/${bucket}/${key}?expires=${String(expiresInSeconds)}`,
      );
    },
    readObject: (bucket, key) => {
      const bytes = objects.get(`${bucket}/${key}`);
      if (bytes === undefined) {
        return Promise.reject(new Error(`no object at ${bucket}/${key}`));
      }
      return Promise.resolve(bytes);
    },
  };
}

/**
 * Supabase Auth, recorded rather than contacted.
 *
 * The second and last substitution in this suite, and the reason is the same
 * as the storage one: an invitation e-mail cannot be sent from a machine with
 * no credential, and there is no offline stand-in for Supabase's admin API.
 *
 * What it costs, and what it does not: every decision this system makes about
 * an invitation is still exercised for real — the permission check, the
 * duplicate-address refusal, the order in which the identity and the record
 * are created, the audit entry, and the refusal when no adapter is configured.
 * What is not exercised is whether Supabase delivers the message, which is
 * Supabase's behaviour rather than this system's.
 *
 * The adapter writes to `auth.users` because in a real deployment Supabase
 * does exactly that, in this same database. So the foreign key from
 * `employees.auth_user_id` is satisfied the way it genuinely would be, and a
 * handler that invented an identity would still fail here.
 */
export interface RecordedIdentity extends IdentityPort {
  invitations: { email: string; fullName: string }[];
  /** Accounts created with a server-generated initial password (DECISIONS.md §8). */
  creates: { email: string; fullName: string; password: string }[];
  /** Passwords set by a management reset. Recorded in memory only — never in the database. */
  passwordsSet: { authUserId: string; password: string }[];
  resets: { email: string }[];
  disables: { authUserId: string; disabled: boolean }[];
  /**
   * Makes the next lock at the provider fail with this error.
   *
   * A provider that is down is a real situation, and the property under test
   * is that a disablement already committed to the database is not undone by
   * it. Cleared after one use, so a test cannot leave the next one broken.
   */
  disableFailure: Error | null;
  /** Second factors removed at the provider (Doc 2 §19.2), in order. */
  factorDeletions: { authUserId: string; factorId: string }[];
  /** Makes the next factor removal fail with this error. Cleared after one use. */
  factorDeletionFailure: Error | null;
}

export function recordingIdentity(pool: Pool): RecordedIdentity {
  const invitations: { email: string; fullName: string }[] = [];
  const creates: { email: string; fullName: string; password: string }[] = [];
  const passwordsSet: { authUserId: string; password: string }[] = [];
  const resets: { email: string }[] = [];
  const disables: { authUserId: string; disabled: boolean }[] = [];
  const factorDeletions: { authUserId: string; factorId: string }[] = [];

  const recorded: RecordedIdentity = {
    invitations,
    creates,
    passwordsSet,
    resets,
    disables,
    disableFailure: null,
    factorDeletions,
    factorDeletionFailure: null,
    inviteUser: async (input) => {
      invitations.push({ email: input.email, fullName: input.fullName });

      // Reuses an existing identity for the same address, exactly as the
      // Supabase adapter does: somebody already known by that address gets one
      // account, and the database trigger is what stops it holding two records.
      const existing = await pool.query<{ id: string }>(
        `select id from auth.users where lower(email) = lower($1)`,
        [input.email],
      );
      const found = existing.rows[0];
      if (found !== undefined) return { authUserId: found.id, created: false };

      const created = await pool.query<{ id: string }>(
        `insert into auth.users (id, email) values (gen_random_uuid(), $1) returning id`,
        [input.email],
      );
      return { authUserId: created.rows[0]!.id, created: true };
    },
    /*
     * The initial-password account (DECISIONS.md §8): a real auth.users row,
     * exactly as Supabase would write one, so the employees foreign key is
     * satisfied genuinely. The password is recorded on this object — test
     * memory, so a suite can assert the provider received exactly what the
     * response answered — and reaches the database nowhere, which the suite
     * also asserts by scanning it.
     */
    createUserWithPassword: async (input) => {
      creates.push({ email: input.email, fullName: input.fullName, password: input.password });
      const created = await pool.query<{ id: string }>(
        `insert into auth.users (id, email) values (gen_random_uuid(), $1) returning id`,
        [input.email],
      );
      return { authUserId: created.rows[0]!.id };
    },
    setUserPassword: (input) => {
      passwordsSet.push(input);
      return Promise.resolve();
    },
    sendPasswordReset: (input) => {
      resets.push({ email: input.email });
      return Promise.resolve();
    },
    setUserDisabled: (input) => {
      const failure = recorded.disableFailure;
      recorded.disableFailure = null;
      if (failure !== null) return Promise.reject(failure);
      disables.push(input);
      return Promise.resolve();
    },
    /*
     * Removes the row from `auth.mfa_factors`, because in a real deployment
     * Supabase Auth does exactly that, in this same database — so the gate's
     * next read sees the factor gone the way it genuinely would.
     */
    deleteMfaFactor: async (input) => {
      const failure = recorded.factorDeletionFailure;
      recorded.factorDeletionFailure = null;
      if (failure !== null) throw failure;
      factorDeletions.push(input);
      await pool.query(`delete from auth.mfa_factors where id = $1 and user_id = $2`, [
        input.factorId,
        input.authUserId,
      ]);
    },
  };

  return recorded;
}

export interface ApiClientOptions {
  /** The Supabase auth user the request is made as; null is unauthenticated. */
  as: string | null;
  idempotencyKey?: string | null;
  /** Overrides the server clock, for testing cancellation windows and SLAs. */
  now?: Date;
  /** Display mode (finding 20): the X-Display-As value this request carries. */
  displayAs?: string;
}

export interface ApiCall {
  status: number;
  body: unknown;
  /** Transport headers the router asked for, such as Retry-After on a 429. */
  headers?: Readonly<Record<string, string>>;
}

export interface TestApi {
  storage: RecordedStorage;
  /** What would have been asked of Supabase Auth. */
  identity: RecordedIdentity;
  get: (path: string, options: ApiClientOptions) => Promise<ApiCall>;
  post: (path: string, body: unknown, options: ApiClientOptions) => Promise<ApiCall>;
  patch: (path: string, body: unknown, options: ApiClientOptions) => Promise<ApiCall>;
  /** A soft-delete. No body, like the client. */
  delete: (path: string, options: ApiClientOptions) => Promise<ApiCall>;
  /**
   * The typed client the apps use, signed in as this auth user.
   *
   * Requests travel the whole way an app's do — the client builds the URL,
   * the headers, the idempotency key and the JSON body, and turns an error
   * envelope into an ApiClientError — and arrive at this same router. So a
   * flow tested through it is tested through the code a screen calls, not
   * through a hand-written request that could disagree with it.
   */
  client: (as: string | null) => ApiClient;
  /** `fetch`, answered by this router: for building a client the way an app does. */
  fetch: typeof globalThis.fetch;
  logs: Record<string, unknown>[];
  /**
   * What would have gone to Sentry.
   *
   * The transport is a Deno file; the decision about which failures are worth
   * reporting, and what is stripped before they leave, is in the router. This
   * is that decision, made observable.
   */
  reports: Record<string, unknown>[];
  /**
   * Makes the next database query whose text matches `pattern` throw, as a
   * driver fault would. The one way to put a genuine unhandled failure in front
   * of the router now that a malformed path id is refused before any query.
   */
  failNextQuery: (pattern: RegExp) => void;
  /**
   * The immediate dispatch, when `immediateDispatch` was asked for: how many
   * requests kicked it, what its runs threw, and a promise that it has
   * finished. A test awaits `idle()` before it ends, so no background send
   * outlives it into the next test's truncate. Without the option, nothing
   * is ever kicked and `idle()` is already settled.
   */
  dispatch: {
    readonly kicks: number;
    readonly failures: readonly unknown[];
    idle: () => Promise<void>;
  };
}

export interface TestApiOptions {
  /**
   * Omit the identity adapter, to exercise a deployment that has none.
   * Such a deployment refuses with NOT_CONFIGURED rather than pretending an
   * invitation was sent.
   */
  withoutIdentity?: boolean;
  /**
   * Roles this deployment requires to enrol a second factor — the
   * `ARGAMAN_MFA_REQUIRED_ROLES` switch (Doc 2 §19.2). Absent, none: the
   * suite's default is Staging's.
   */
  mfaRequiredRoles?: readonly MfaRole[];
  /**
   * Which deployment the router believes it is - display mode (finding 20)
   * is read-only when this says 'production'. Absent: writable, like Staging.
   */
  environment?: string;
  /**
   * A different identity adapter for the router — the Edge Function's real
   * Supabase adapter over the fake auth server, say. `identity` on the
   * returned harness is still the recorder, which then records nothing.
   */
  identityAdapter?: IdentityPort;
  /**
   * Send what a request queued as soon as it has committed, the way the Edge
   * Function does (owner instruction, round 2a item 1, 2026-09-29): the
   * router's `notificationsQueued` hook kicks a coalesced dispatch with these
   * adapters and this mode. Off by default, so every other test sees a queue
   * that only moves when it dispatches by hand, exactly as before.
   */
  immediateDispatch?: { adapters: NotificationAdapters; mode?: NotificationDeliveryMode };
}

export function createTestApi(pool: Pool, options: TestApiOptions = {}): TestApi {
  const real = pgDatabase(pool);
  let failOn: RegExp | null = null;
  const faulty = <TRow>(text: string, params?: readonly unknown[]): Promise<TRow[]> => {
    if (failOn?.test(text) === true) {
      failOn = null;
      return Promise.reject(new Error('simulated driver fault: connection reset'));
    }
    return real.query<TRow>(text, params);
  };
  const database: Database = {
    query: faulty,
    transaction: (work) =>
      real.transaction((tx) =>
        work({
          query: <TRow>(text: string, params?: readonly unknown[]) =>
            failOn?.test(text) === true ? faulty<TRow>(text, params) : tx.query<TRow>(text, params),
        }),
      ),
  };
  const storage = recordingStorage();
  const identity = recordingIdentity(pool);
  const logs: Record<string, unknown>[] = [];
  const reports: Record<string, unknown>[] = [];
  let clock: Date | undefined;

  // The same wiring as supabase/functions/api/index.ts, over the real
  // database rather than the fault-injecting one: a background send is not
  // part of the request a test is failing on purpose.
  const dispatchFailures: unknown[] = [];
  let dispatchKicks = 0;
  const immediate = options.immediateDispatch;
  const kicker =
    immediate === undefined
      ? null
      : createDispatchKicker(
          () =>
            dispatchNotifications(real, {
              adapters: immediate.adapters,
              ...(immediate.mode === undefined ? {} : { mode: immediate.mode }),
            }),
          { onError: (error) => dispatchFailures.push(error) },
        );

  const router = new Router({
    database,
    storage,
    ...(options.withoutIdentity === true ? {} : { identity: options.identityAdapter ?? identity }),
    // Resolves the header to an identity. Production verifies the token
    // against Supabase Auth; everything downstream of identity is identical.
    // A bare id is the id; a JWT (one minted by tests/helpers/mfa.ts or by the
    // fake auth server) is read for its `sub`, so a test can hold a session
    // at a stated assurance level the way a real client does.
    authenticate: (headers) => {
      const token = bearerTokenOf(headers);
      if (token === null) return Promise.resolve(null);
      return Promise.resolve(callerFromBearer(token));
    },
    // The same decoding production uses on its verified token (mfa.ts).
    assurance: (headers) => {
      const token = bearerTokenOf(headers);
      return Promise.resolve(token === null ? 'aal1' : assuranceFromAccessToken(token));
    },
    ...(options.environment === undefined ? {} : { environment: options.environment }),
    ...(options.mfaRequiredRoles === undefined
      ? {}
      : { mfaRequiredRoles: options.mfaRequiredRoles }),
    newRequestId: () => randomUUID(),
    log: (entry) => logs.push(entry),
    reportError: (entry) => reports.push(entry),
    now: () => clock ?? new Date(),
    ...(kicker === null
      ? {}
      : {
          notificationsQueued: () => {
            dispatchKicks += 1;
            void kicker.kick();
          },
        }),
  });

  for (const route of allRoutes) router.register(route);

  const call = async (
    method: string,
    path: string,
    body: unknown,
    options: ApiClientOptions,
  ): Promise<ApiCall> => {
    clock = options.now;

    const [pathname, search = ''] = path.split('?');
    const headers = new Headers();
    if (options.as !== null) headers.set('Authorization', `Bearer ${options.as}`);
    if (options.idempotencyKey !== undefined && options.idempotencyKey !== null) {
      headers.set('Idempotency-Key', options.idempotencyKey);
    }
    if (options.displayAs !== undefined) headers.set('X-Display-As', options.displayAs);

    const response = await router.handle({
      method,
      path: pathname!,
      query: new URLSearchParams(search),
      body,
      headers,
    });

    clock = undefined;
    return response;
  };

  /** `fetch`, answered by the router instead of the network. */
  const routerFetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
    const rawBody = init?.body;
    const response = await router.handle({
      method: init?.method ?? 'GET',
      // The function sees /api/<route>; the router is registered without it.
      path: routePathFromFunctionPath(url.pathname),
      query: url.searchParams,
      body: typeof rawBody === 'string' ? (JSON.parse(rawBody) as unknown) : undefined,
      headers: new Headers(init?.headers),
    });
    return new Response(JSON.stringify(response.body), {
      status: response.status,
      headers: { 'Content-Type': 'application/json', ...(response.headers ?? {}) },
    });
  };

  return {
    logs,
    reports,
    dispatch: {
      get kicks() {
        return dispatchKicks;
      },
      failures: dispatchFailures,
      idle: () => kicker?.idle() ?? Promise.resolve(),
    },
    fetch: routerFetch,
    failNextQuery: (pattern) => {
      failOn = pattern;
    },
    storage,
    identity,
    client: (as) =>
      new ApiClient({
        baseUrl: 'http://api.test/functions/v1/api',
        getAccessToken: () => as,
        fetch: routerFetch,
      }),
    get: (path, options) => call('GET', path, undefined, options),
    post: (path, body, options) =>
      call('POST', path, body, {
        // Every state-changing endpoint requires a key; generating one by
        // default keeps each test's intent about the endpoint rather than
        // about plumbing. A test that cares supplies its own.
        idempotencyKey: options.idempotencyKey ?? randomUUID(),
        ...options,
      }),
    patch: (path, body, options) =>
      call('PATCH', path, body, {
        idempotencyKey: options.idempotencyKey ?? randomUUID(),
        ...options,
      }),
    delete: (path, options) =>
      call('DELETE', path, undefined, {
        idempotencyKey: options.idempotencyKey ?? randomUUID(),
        ...options,
      }),
  };
}

/**
 * Who a test bearer names.
 *
 * Two shapes. A bare auth user id — what almost every test sends — names a
 * caller whose session the harness does not model, so the router's session
 * check has nothing to look up. A JWT-shaped token, as `FakeGoTrue` issues,
 * carries `sub` and `session_id`, and the router checks that session against
 * the real `auth.sessions` table exactly as it does in production. The
 * signature is not verified here — that would test Supabase, not this system —
 * which is the one thing this function leaves out.
 */
export function callerFromBearer(token: string): VerifiedCaller | null {
  const parts = token.split('.');
  if (parts.length !== 3) return { authUserId: token, sessionId: null };
  try {
    const claims = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as {
      sub?: unknown;
      session_id?: unknown;
    };
    if (typeof claims.sub !== 'string') return null;
    return {
      authUserId: claims.sub,
      sessionId: typeof claims.session_id === 'string' ? claims.session_id : null,
    };
  } catch {
    return null;
  }
}

/** Narrows a response body to its data, failing loudly on an error envelope. */
export function expectData<T>(call: ApiCall): T {
  const body = call.body as {
    success: boolean;
    data?: T;
    error?: { code: string; message: string };
  };
  if (!body.success) {
    throw new Error(
      `Expected success but got ${String(body.error?.code)}: ${String(body.error?.message)}`,
    );
  }
  return body.data as T;
}

export function errorCode(call: ApiCall): string {
  const body = call.body as { success: boolean; error?: { code: string } };
  return body.error?.code ?? 'NO_ERROR';
}
