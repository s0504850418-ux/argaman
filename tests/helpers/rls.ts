import type { Pool, PoolClient } from 'pg';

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
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('set local role authenticated');
    if (authUserId === null) {
      // An unauthenticated caller: the claim is absent, so auth.uid() is null.
      await client.query(`select set_config('request.jwt.claims', '', true)`);
    } else {
      await client.query(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: authUserId, role: 'authenticated' }),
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
