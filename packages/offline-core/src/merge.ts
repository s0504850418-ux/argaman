import type { QueuedChange } from './types.ts';

/**
 * OFFLINE_SYNC_SPEC.md §5: "field-level merge where safe".
 *
 * Given a change the server refused as stale and the state the server sent
 * back with the refusal, returns the version to send it again against — or
 * null when merging is not safe and the conflict must be surfaced.
 *
 * Safe only for a checklist entry, and only when every item it writes still
 * holds, on the server, exactly what it held on the phone when the entry was
 * made (`baseResults`). Then whoever moved the version touched other items,
 * the server merges items one by one (`results || new`), and sending the
 * entry on top of their write loses nothing of theirs or of the technician's.
 * An item both changed — its result or its note — is not safe.
 *
 * Never for a status: §5's first hard exception says a status transition is
 * never silently overwritten. Never without a base: a queue entry from before
 * bases were kept carries no evidence, and a guess is not a merge. (§5's
 * second hard exception, financial records, is not reachable: nothing
 * financial is queued offline.)
 */
export function fieldMergeBase(change: QueuedChange, current: unknown): number | null {
  const operation = change.operation;
  if (operation.kind !== 'checklist_results') return null;
  const base = operation.baseResults;
  if (base === undefined) return null;
  if (!isInstance(current)) return null;

  for (const key of Object.keys(operation.results)) {
    if (!Object.hasOwn(base, key)) return null;
    if (!sameEntry(current.results[key] ?? null, base[key] ?? null)) return null;
  }
  return current.version;
}

interface Instance {
  version: number;
  results: Record<string, unknown>;
}

function isInstance(value: unknown): value is Instance {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record['version'] === 'number' &&
    Number.isInteger(record['version']) &&
    typeof record['results'] === 'object' &&
    record['results'] !== null &&
    !Array.isArray(record['results'])
  );
}

function sameEntry(
  server: unknown,
  phone: { result: string; note: string | null } | null,
): boolean {
  if (phone === null || server === null) return phone === null && server === null;
  if (typeof server !== 'object') return false;
  const entry = server as { result?: unknown; note?: unknown };
  return entry.result === phone.result && (entry.note ?? null) === phone.note;
}
