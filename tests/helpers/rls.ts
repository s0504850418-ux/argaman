import { randomUUID } from 'node:crypto';

import type { Pool, PoolClient } from 'pg';

/**
 * The session a signed-in client's token names.
 *
 * Since 20260927495000 every row a client reads through PostgREST is behind a
 * restrictive policy: the token's `session_id` must name a live row of
 * `auth.sessions` for its own user, and an account holding a verified second
 * factor must present `aal2`. So a caller here holds what a real device holds
 * — a session row, written inside the same rolled-back transaction — and a
 * test that is about something else keeps meaning what it meant.
 *
 *   live      — a session row, not_after unset (the default)
 *   ended     — the row existed and was deleted: signed out, or revoked
 *   expired   — the row is there, its not_after has passed
 *   malformed — the claim is not a uuid
 *   none      — no session_id claim at all
 */
export type SessionState = 'live' | 'ended' | 'expired' | 'malformed' | 'none';

export interface AuthUserOptions {
  session?: SessionState;
  aal?: 'aal1' | 'aal2';
  /** Claims beyond sub, role, session_id and aal — what a forged token might add. */
  extraClaims?: Record<string, unknown>;
  /**
   * Runs on the connection before it becomes `authenticated`, as the test's own
   * superuser, inside the transaction: a factor enrolled, say, that the
   * rollback then removes.
   */
  prepare?: (client: PoolClient) => Promise<void>;
}

/**
 * Writes the session row a token would name, and returns the claim for it.
 *
 * A caller whose user is not in auth.users (a stranger's id) gets a session id
 * that names nothing, which is what such a token would carry.
 */
export async function sessionClaimFor(
  client: PoolClient,
  authUserId: string,
  state: SessionState,
  aal: 'aal1' | 'aal2',
): Promise<string | null> {
  if (state === 'none') return null;
  if (state === 'malformed') return 'not-a-session';

  const { rows } = await client.query<{ id: string }>(
    `insert into auth.sessions (id, user_id, aal, not_after)
     select gen_random_uuid(), $1::uuid, $2::auth.aal_level,
            case when $3::boolean then now() - interval '1 minute' end
      where exists (select 1 from auth.users where id = $1::uuid)
     returning id`,
    [authUserId, aal, state === 'expired'],
  );
  const id = rows[0]?.id ?? randomUUID();
  if (state === 'ended') {
    await client.query(`delete from auth.sessions where id = $1`, [id]);
  }
  return id;
}

/**
 * Runs a query the way a signed-in client does.
 *
 * PostgREST connects as `authenticated` and sets `request.jwt.claims` from the
 * verified JWT; `auth.uid()` reads that setting. Doing the same here means a
 * policy is exercised through exactly the mechanism it will face in
 * production, rather than through a simulation of it.
 *
 * Everything runs inside a transaction that is always rolled back, so a
 * permission test can never leave state behind for the next one, and `set
 * local` cannot leak the role onto a pooled connection.
 */
export async function asAuthUser<T>(
  pool: Pool,
  authUserId: string | null,
  run: (client: PoolClient) => Promise<T>,
  options: AuthUserOptions = {},
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await options.prepare?.(client);
    if (authUserId === null) {
      await client.query('set local role authenticated');
      // An unauthenticated caller: the claim is absent, so auth.uid() is null.
      await client.query(`select set_config('request.jwt.claims', '', true)`);
    } else {
      const aal = options.aal ?? 'aal1';
      const sessionId = await sessionClaimFor(client, authUserId, options.session ?? 'live', aal);
      await client.query('set local role authenticated');
      await client.query(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({
          sub: authUserId,
          role: 'authenticated',
          aal,
          ...(sessionId === null ? {} : { session_id: sessionId }),
          ...(options.extraClaims ?? {}),
        }),
      ]);
    }
    return await run(client);
  } finally {
    await client.query('rollback').catch(() => undefined);
    client.release();
  }
}

/** Ids of the rows a caller can actually see in a table, for a given probe set. */
export async function visibleIds(
  pool: Pool,
  authUserId: string | null,
  table: string,
  candidateIds: readonly string[],
): Promise<string[]> {
  return asAuthUser(pool, authUserId, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `select id from public.${table} where id = any($1::uuid[]) order by id`,
      [candidateIds],
    );
    return rows.map((row) => row.id);
  });
}

/** True when the caller can read at least one row of the table at all. */
export async function canReadAny(
  pool: Pool,
  authUserId: string | null,
  table: string,
): Promise<boolean> {
  return asAuthUser(pool, authUserId, async (client) => {
    try {
      const { rows } = await client.query<{ count: string }>(
        `select count(*) as count from public.${table}`,
      );
      return Number(rows[0]?.count ?? 0) > 0;
    } catch (error) {
      // A missing SELECT grant is a refusal too, and a stronger one than an
      // empty result: the caller cannot even ask.
      if (isPermissionDenied(error)) return false;
      throw error;
    }
  });
}

export function isPermissionDenied(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === '42501'
  );
}
