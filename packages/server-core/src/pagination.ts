import type { SqlExecutor } from './database.ts';

/**
 * Cursor pagination, per API_CONTRACTS.md section 6.
 *
 * Offset pagination skips or repeats rows when the underlying set changes
 * between pages, and visits are generated in bulk, so the set does change. A
 * cursor is a keyset instead: the sort key of the last row returned, opaque to
 * the client so the shape can change without breaking an installed app.
 *
 * btoa/atob rather than Buffer, so the same code runs under Deno and Node with
 * no polyfill. The parts are encoded as UTF-8 first: a sort key is a
 * timestamp, a uuid or a name, and a name is Hebrew. btoa alone accepts
 * Latin-1 only, and on 2026-09-27 the owner's site list failed on Staging the
 * first time a page ended on a Hebrew name. UTF-8 of ASCII is the same bytes,
 * so a cursor issued before the change still decodes. The separator is a
 * control character that no sort key contains.
 */

const SEPARATOR = '\u0001';

export function encodeCursor(...parts: readonly string[]): string {
  const bytes = new TextEncoder().encode(parts.join(SEPARATOR));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * Returns the cursor's parts, or null when there is no usable cursor.
 *
 * A malformed or stale cursor reads as "start from the beginning" rather than
 * as an error: it is opaque to the client, so there is nothing the caller
 * could have done differently, and failing the request would turn a truncated
 * URL into a dead end.
 */
export function decodeCursor(
  cursor: string | null | undefined,
  expectedParts: number,
): string[] | null {
  if (cursor == null || cursor === '') return null;
  let decoded: string;
  try {
    const binary = atob(cursor);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  const parts = decoded.split(SEPARATOR);
  return parts.length === expectedParts ? parts : null;
}

/** The single-value case: the cursor is one sort key. */
export function decodeSingleCursor(cursor: string | null | undefined): string | null {
  return decodeCursor(cursor, 1)?.[0] ?? null;
}

/**
 * The newest-first lists: sorted by an instant, then by id.
 *
 * Until 2026-09-27 their cursor was the last row's instant alone, read back
 * through a JavaScript Date, and the next page asked for rows strictly older.
 * That lost rows twice over: every row sharing the boundary row's instant —
 * a bulk insert in one transaction gives a whole batch the same one — and
 * every row in the same millisecond, because Postgres keeps microseconds and
 * a Date does not. Walked seven at a time, a list of 120 tickets returned 94
 * (`tests/integration/pagination-walk.test.ts`).
 *
 * The cursor is now the pair the list is sorted by, the instant at full
 * precision as the database formats it, and the page after it is
 * `(instant, id) < (cursor instant, cursor id)`.
 */
function instantCursorSql(column: string): string {
  return `to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

const SQL_NAME = /^[a-z_]+(\.[a-z_]+)?$/;

/**
 * The cursor after the row `id` of a newest-first list.
 *
 * The instant is read back from the row by its primary key rather than taken
 * from the page, because the page's value has been through the driver's Date
 * and lost its microseconds. One lookup, only when there is a next page.
 * `table` and `column` are names from the calling code, never from a request.
 */
export async function nextInstantCursor(
  sql: SqlExecutor,
  source: { table: string; column: string },
  id: string,
): Promise<string> {
  if (!SQL_NAME.test(source.table) || !SQL_NAME.test(source.column)) {
    throw new Error(`nextInstantCursor: not a name: ${source.table}.${source.column}`);
  }
  const rows = await sql.query<{ instant: string }>(
    `select ${instantCursorSql(source.column)} as instant from ${source.table} where id = $1`,
    [id],
  );
  const instant = rows[0]?.instant;
  if (instant === undefined) throw new Error(`nextInstantCursor: no row ${id} in ${source.table}`);
  return encodeCursor(instant, id);
}

const INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Sorts after every id, so an instant-only cursor keeps the rows at that instant. */
const AFTER_EVERY_ID = 'ffffffff-ffff-ffff-ffff-ffffffffffff';

/**
 * The (instant, id) a newest-first page continues from, or null to start.
 *
 * A cursor issued before the change carried the instant alone; it still
 * works, as "older than this instant, or at it". Anything that is not a
 * well-formed instant and id reads as no cursor — it would otherwise reach
 * Postgres as a cast that fails and answer 500.
 */
export function decodeInstantCursor(
  cursor: string | null | undefined,
): { instant: string; id: string } | null {
  const pair = decodeCursor(cursor, 2);
  if (pair !== null) {
    const [instant = '', id = ''] = pair;
    return INSTANT_PATTERN.test(instant) && ID_PATTERN.test(id) ? { instant, id } : null;
  }
  const instant = decodeSingleCursor(cursor);
  return instant !== null && INSTANT_PATTERN.test(instant) ? { instant, id: AFTER_EVERY_ID } : null;
}

export function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}
