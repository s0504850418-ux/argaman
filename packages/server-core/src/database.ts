/**
 * The database port.
 *
 * The service layer runs in two places: Deno inside Supabase Edge Functions in
 * production, and Node under Vitest for the integration suite. Rather than
 * pick a driver and make one of those environments live with it, everything
 * here talks to this interface, and each runtime supplies a thin adapter.
 *
 * The port is parameterised SQL and transactions, nothing more. There is no
 * query builder and no ORM: PRE_IMPLEMENTATION_CHECKLIST.md section 5 makes
 * the migrations the single source of schema truth, and a second tool with its
 * own opinion about the schema is exactly what that decision rules out.
 */

export interface SqlExecutor {
  /**
   * Runs a parameterised statement. Values are always bound, never
   * interpolated, so a caller cannot construct an injection even by accident.
   */
  query<TRow = Record<string, unknown>>(text: string, params?: readonly unknown[]): Promise<TRow[]>;
}

export interface Database extends SqlExecutor {
  /**
   * Runs `work` inside one transaction, committing on return and rolling back
   * on throw.
   *
   * Doc 2 section 19.9 requires real transactions for compound operations. In
   * this system that is most of them: creating a charge while updating a
   * ticket, closing a plan version while opening the next, recording an
   * approval while moving an overage forward. Half of any of those is worse
   * than none of it.
   */
  transaction<T>(work: (tx: SqlExecutor) => Promise<T>): Promise<T>;
}

/** Returns the single row a statement was expected to produce, or null. */
export async function queryOne<TRow>(
  sql: SqlExecutor,
  text: string,
  params?: readonly unknown[],
): Promise<TRow | null> {
  const rows = await sql.query<TRow>(text, params);
  return rows[0] ?? null;
}

/**
 * Applies an update guarded by the caller's expected version.
 *
 * This is the optimistic concurrency check from OFFLINE_SYNC_SPEC.md section 4,
 * expressed once so no write path invents its own. Zero affected rows means
 * the server has moved on since the client last read the record, which is a
 * conflict rather than a failure — the caller decides what to tell the user.
 */
export async function updateIfVersionMatches<TRow>(
  sql: SqlExecutor,
  options: {
    table: string;
    id: string;
    expectedVersion: number;
    /** Column assignments, already parameterised, starting at $3. */
    assignments: string;
    params: readonly unknown[];
    returning?: string;
  },
): Promise<TRow | null> {
  const rows = await sql.query<TRow>(
    `update public.${options.table}
        set ${options.assignments}
      where id = $1 and version = $2
      returning ${options.returning ?? '*'}`,
    [options.id, options.expectedVersion, ...options.params],
  );
  return rows[0] ?? null;
}
