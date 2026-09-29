import { randomUUID } from 'node:crypto';

import type { Pool, PoolClient } from 'pg';

import { Router, allRoutes, assuranceFromAccessToken, bearerTokenOf } from '@argaman/server-core';
import type { Database, IdentityPort, SqlExecutor } from '@argaman/server-core';

import { callerFromBearer, recordingStorage } from './api.ts';
import type { ApiCall, RecordedStorage } from './api.ts';

/**
 * The real router, every request inside a transaction that is rolled back.
 *
 * The route matrix sends several thousand requests against one world, and a
 * permission suite whose cases change the world for each other proves less
 * than it claims: the tenth role to try a state transition finds the record
 * already moved by the ninth. So each request here runs on one pinned
 * connection inside a transaction that is always rolled back, and every role
 * meets the same world.
 *
 * The rollback is also what makes "a refused request leaves the database
 * unchanged" checkable without trusting a count of anything: the fingerprint
 * of every public table is taken inside the same transaction, before and after
 * the request, so a write the request made is seen before it is discarded.
 *
 * What the handlers see is the same `Database` port production gives them,
 * with the same semantics:
 *
 *   * a plain query behaves as if autocommitted — it runs inside its own
 *     savepoint, so a statement that fails (a unique violation the idempotency
 *     layer catches, say) does not poison the request's transaction;
 *   * `transaction(work)` is a savepoint: its writes stand together or not at
 *     all, exactly as a real transaction's would inside the outer one.
 *
 * Authentication is the same substitution the rest of the suite makes: the
 * bearer token is the auth user id. Everything after identity is real.
 */

export interface IsolatedApi {
  storage: RecordedStorage;
  logs: Record<string, unknown>[];
  /** Runs `work` inside a transaction on the pinned connection, then rolls it back. */
  isolated: <T>(work: () => Promise<T>) => Promise<T>;
  /** Sends one request through the router. Only valid inside `isolated`. */
  call: (request: IsolatedRequest) => Promise<ApiCall>;
  /**
   * A fingerprint of every public table: row count and an md5 over the rows.
   * Only valid inside `isolated`, where it sees the request's uncommitted writes.
   */
  fingerprint: () => Promise<Map<string, string>>;
  /** The pinned connection, for a test that needs to look inside the transaction. */
  client: PoolClient;
  release: () => void;
}

export interface IsolatedRequest {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  /** Path with the /api/v1 prefix already stripped, with any query string. */
  path: string;
  body?: unknown;
  /** The auth user id; null is a request with no bearer token. */
  as: string | null;
  /** Sent on every state-changing request unless explicitly null. */
  idempotencyKey?: string | null;
}

/**
 * Tables whose rows a refused request may legitimately touch.
 *
 * `rate_limit_counters`: the router spends a request's allowance after
 * identity and before the handler (router.ts, "Throttling, after identity and
 * before anything is done"), so a refused request still counts against the
 * caller's limit. That is the limiter working, not a write the refusal let
 * through, and it holds nothing a caller could read or use.
 */
export const MACHINERY_TABLES: readonly string[] = ['rate_limit_counters'];

export async function createIsolatedApi(pool: Pool): Promise<IsolatedApi> {
  const client = await pool.connect();
  let savepoint = 0;

  const raw = async <TRow>(text: string, params?: readonly unknown[]): Promise<TRow[]> => {
    const result = await client.query<Record<string, unknown>>(text, params as unknown[]);
    return result.rows as TRow[];
  };

  const inSavepoint = async <T>(work: () => Promise<T>): Promise<T> => {
    savepoint += 1;
    const name = `sp_${String(savepoint)}`;
    await client.query(`savepoint ${name}`);
    try {
      const outcome = await work();
      await client.query(`release savepoint ${name}`);
      return outcome;
    } catch (error) {
      await client.query(`rollback to savepoint ${name}`);
      await client.query(`release savepoint ${name}`);
      throw error;
    }
  };

  const database: Database = {
    query: <TRow>(text: string, params?: readonly unknown[]) =>
      inSavepoint(() => raw<TRow>(text, params)),
    transaction: <T>(work: (tx: SqlExecutor) => Promise<T>) =>
      inSavepoint(() => work({ query: raw })),
  };

  /*
   * Supabase Auth, recorded. Same behaviour as `recordingIdentity` in api.ts,
   * but writing `auth.users` on the pinned connection, so an invitation made
   * by a positive case is rolled back with everything else.
   */
  const identity: IdentityPort = {
    inviteUser: async (input) => {
      const existing = await raw<{ id: string }>(
        `select id from auth.users where lower(email) = lower($1)`,
        [input.email],
      );
      const found = existing[0];
      if (found !== undefined) return { authUserId: found.id, created: false };
      const created = await raw<{ id: string }>(
        `insert into auth.users (id, email) values (gen_random_uuid(), $1) returning id`,
        [input.email],
      );
      return { authUserId: created[0]!.id, created: true };
    },
    // The initial-password account (DECISIONS.md §8): a real auth.users row
    // on the pinned connection, so a positive case rolls back with the rest.
    // The password itself is written nowhere, exactly as in production.
    createUserWithPassword: async (input) => {
      const created = await raw<{ id: string }>(
        `insert into auth.users (id, email) values (gen_random_uuid(), $1) returning id`,
        [input.email],
      );
      return { authUserId: created[0]!.id };
    },
    setUserPassword: () => Promise.resolve(),
    sendPasswordReset: () => Promise.resolve(),
    setUserDisabled: () => Promise.resolve(),
    // As the main harness does: Supabase Auth removes the factor row in this
    // same database. On the pinned connection, so it rolls back too.
    deleteMfaFactor: async (input) => {
      await raw(`delete from auth.mfa_factors where id = $1 and user_id = $2`, [
        input.factorId,
        input.authUserId,
      ]);
    },
  };

  const storage = recordingStorage();
  const logs: Record<string, unknown>[] = [];

  const router = new Router({
    database,
    storage,
    identity,
    // The same identity resolution as the main harness (api.ts): a bare id
    // is the id, a JWT is read for `sub` and `session_id`, and the assurance
    // level comes from the token the way production decodes it (mfa.ts).
    authenticate: (headers) => {
      const token = bearerTokenOf(headers);
      return Promise.resolve(token === null ? null : callerFromBearer(token));
    },
    assurance: (headers) => {
      const token = bearerTokenOf(headers);
      return Promise.resolve(token === null ? 'aal1' : assuranceFromAccessToken(token));
    },
    newRequestId: () => randomUUID(),
    log: (entry) => logs.push(entry),
  });
  for (const route of allRoutes) router.register(route);

  const publicTables = (
    await raw<{ table_name: string }>(
      `select table_name from information_schema.tables
        where table_schema = 'public' and table_type = 'BASE TABLE'
        order by table_name`,
    )
  )
    .map((row) => row.table_name)
    .filter((table) => !MACHINERY_TABLES.includes(table));

  const fingerprintSql = publicTables
    .map(
      (table) =>
        `select '${table}'::text as t, count(*)::text || ':' ||
                coalesce(md5(string_agg(x::text, '|' order by x::text)), '') as h
           from public.${table} x`,
    )
    .join('\nunion all\n');

  return {
    storage,
    logs,
    client,
    release: () => client.release(),
    isolated: async <T>(work: () => Promise<T>): Promise<T> => {
      await client.query('begin');
      try {
        return await work();
      } finally {
        await client.query('rollback');
      }
    },
    call: async (request) => {
      const [pathname, search = ''] = request.path.split('?');
      const headers = new Headers();
      if (request.as !== null) headers.set('Authorization', `Bearer ${request.as}`);
      const key = request.idempotencyKey === undefined ? randomUUID() : request.idempotencyKey;
      if (key !== null && request.method !== 'GET') headers.set('Idempotency-Key', key);
      return router.handle({
        method: request.method,
        path: pathname!,
        query: new URLSearchParams(search),
        body: request.body,
        headers,
      });
    },
    fingerprint: async () => {
      const rows = await raw<{ t: string; h: string }>(fingerprintSql);
      return new Map(rows.map((row) => [row.t, row.h]));
    },
  };
}

/** The tables whose fingerprint differs between two snapshots. */
export function changedTables(before: Map<string, string>, after: Map<string, string>): string[] {
  const changed: string[] = [];
  for (const [table, hash] of after) {
    if (before.get(table) !== hash) changed.push(table);
  }
  return changed.sort();
}
