import { randomUUID } from 'node:crypto';

import type { Pool, PoolClient } from 'pg';

import { Router, allRoutes } from '@argaman/server-core';
import type { Database, SqlExecutor } from '@argaman/server-core';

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

export interface ApiClientOptions {
  /** The Supabase auth user the request is made as; null is unauthenticated. */
  as: string | null;
  idempotencyKey?: string | null;
  /** Overrides the server clock, for testing cancellation windows and SLAs. */
  now?: Date;
}

export interface ApiCall {
  status: number;
  body: unknown;
}

export interface TestApi {
  get: (path: string, options: ApiClientOptions) => Promise<ApiCall>;
  post: (path: string, body: unknown, options: ApiClientOptions) => Promise<ApiCall>;
  patch: (path: string, body: unknown, options: ApiClientOptions) => Promise<ApiCall>;
  logs: Record<string, unknown>[];
}

export function createTestApi(pool: Pool): TestApi {
  const database = pgDatabase(pool);
  const logs: Record<string, unknown>[] = [];
  let clock: Date | undefined;

  const router = new Router({
    database,
    // Resolves the header to an auth user id. Production verifies the token
    // against Supabase Auth; everything downstream of identity is identical.
    authenticate: (headers) => {
      const header = headers.get('Authorization');
      if (!header?.startsWith('Bearer ')) return Promise.resolve(null);
      const token = header.slice('Bearer '.length);
      return Promise.resolve(token === '' ? null : token);
    },
    newRequestId: () => randomUUID(),
    log: (entry) => logs.push(entry),
    now: () => clock ?? new Date(),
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

  return {
    logs,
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
  };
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
