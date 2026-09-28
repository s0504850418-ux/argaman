import { ApiClientError, getTeamDirectory } from '@argaman/api-client';
import type { ApiClient, TeamDirectoryEntry } from '@argaman/api-client';

/**
 * The team directory, kept on the phone so it answers with no signal
 * (owner instruction, 2026-09-28, items 12ב and 13): a technician standing
 * in a basement can still ring a colleague.
 *
 * The server is asked first and the cache refreshed from every answer; the
 * cache stands in only when the network does not. Pure over its two ports so
 * tests/unit/team-directory-cache.test.ts runs it against memory — which is
 * also why nothing here imports @argaman/mobile-core: its index pulls React
 * Native in, and a Node test cannot parse that. The store shape below is
 * mobile-core's KeyValueStore, restated structurally.
 */

export interface DirectoryStore {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
}

/** mobile-core's isOffline, restated: the failure was the network, not the request. */
function isNetworkFailure(error: unknown): boolean {
  return error instanceof ApiClientError && error.code === 'NETWORK_ERROR';
}

const CACHE_KEY = 'argaman.team-directory.v1';

export interface TeamDirectoryReading {
  entries: TeamDirectoryEntry[];
  /** True when the network failed and the phone's copy stood in. */
  fromCache: boolean;
}

function parseCached(raw: string | null): TeamDirectoryEntry[] | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.filter(
      (entry): entry is TeamDirectoryEntry =>
        typeof entry === 'object' &&
        entry !== null &&
        typeof (entry as { name?: unknown }).name === 'string' &&
        typeof (entry as { role?: unknown }).role === 'string',
    );
  } catch {
    return null;
  }
}

export async function readTeamDirectory(
  api: ApiClient,
  store: DirectoryStore,
): Promise<TeamDirectoryReading> {
  try {
    const entries = await getTeamDirectory(api);
    // Best effort: a cache that could not be written is tomorrow's stale
    // answer, not today's failure.
    await store.setItem(CACHE_KEY, JSON.stringify(entries)).catch(() => undefined);
    return { entries, fromCache: false };
  } catch (thrown: unknown) {
    if (!isNetworkFailure(thrown)) throw thrown;
    const cached = parseCached(await store.getItem(CACHE_KEY).catch(() => null));
    if (cached === null) throw thrown;
    return { entries: cached, fromCache: true };
  }
}

/** Wipes the phone's copy; called with the rest of a session's remains. */
export async function clearTeamDirectoryCache(store: DirectoryStore): Promise<void> {
  await store.removeItem(CACHE_KEY).catch(() => undefined);
}
