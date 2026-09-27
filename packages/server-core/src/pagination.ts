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

export function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}
