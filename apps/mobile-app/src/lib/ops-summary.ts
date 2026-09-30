import { ApiClientError, getOpsSummary } from '@argaman/api-client';
import type { ApiClient, OpsSummary } from '@argaman/api-client';

/**
 * The operations dashboard, kept on the phone so the last loaded numbers
 * still show with no signal (owner instruction, round 2d item 1.6): the home
 * screen says "נכון ל<שעה>" instead of going blank.
 *
 * The exact mechanism of the team directory's cache (`team-directory.ts`),
 * which is the staff surface's one offline precedent: the server is asked
 * first and the cache refreshed from every answer; the cache stands in only
 * when the network does not. The offline store and sync engine are not
 * touched — they are the field surface's (DECISIONS.md §18) and this changes
 * nothing about them. Pure over its two ports so the unit test runs it
 * against memory.
 */

export interface OpsSummaryStore {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
}

/** mobile-core's isOffline, restated: the failure was the network, not the request. */
function isNetworkFailure(error: unknown): boolean {
  return error instanceof ApiClientError && error.code === 'NETWORK_ERROR';
}

const CACHE_KEY = 'argaman.ops-summary.v1';

export interface OpsSummaryReading {
  summary: OpsSummary;
  /** When the numbers were fetched from the server, ISO. */
  fetchedAt: string;
  /** True when the network failed and the phone's copy stood in. */
  fromCache: boolean;
}

interface CachedShape {
  summary: OpsSummary;
  fetchedAt: string;
}

function parseCached(raw: string | null): CachedShape | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const shape = parsed as { summary?: unknown; fetchedAt?: unknown };
    if (typeof shape.fetchedAt !== 'string') return null;
    const summary = shape.summary as OpsSummary | undefined;
    if (
      typeof summary !== 'object' ||
      summary === null ||
      typeof summary.technicians_in_field !== 'number' ||
      typeof summary.visits !== 'object'
    ) {
      return null;
    }
    return { summary, fetchedAt: shape.fetchedAt };
  } catch {
    return null;
  }
}

export async function readOpsSummary(
  api: ApiClient,
  store: OpsSummaryStore,
  now: () => Date = () => new Date(),
): Promise<OpsSummaryReading> {
  try {
    const summary = await getOpsSummary(api);
    const fetchedAt = now().toISOString();
    // Best effort: a cache that could not be written is tomorrow's stale
    // answer, not today's failure.
    await store
      .setItem(CACHE_KEY, JSON.stringify({ summary, fetchedAt } satisfies CachedShape))
      .catch(() => undefined);
    return { summary, fetchedAt, fromCache: false };
  } catch (thrown: unknown) {
    if (!isNetworkFailure(thrown)) throw thrown;
    const cached = parseCached(await store.getItem(CACHE_KEY).catch(() => null));
    if (cached === null) throw thrown;
    return { summary: cached.summary, fetchedAt: cached.fetchedAt, fromCache: true };
  }
}

/** Wipes the phone's copy; called with the rest of a session's remains. */
export async function clearOpsSummaryCache(store: OpsSummaryStore): Promise<void> {
  await store.removeItem(CACHE_KEY).catch(() => undefined);
}
