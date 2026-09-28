import { useCallback } from 'react';

import { readThrough } from '@argaman/offline-core';
import type { CachedRead, LocalStore } from '@argaman/offline-core';
import { useAsync } from '@argaman/mobile-core';
import type { AsyncState } from '@argaman/mobile-core';

import { useOffline } from '@/lib/offline';

/**
 * A field screen's read: the server with a signal, what the phone kept
 * without one (owner instruction, round 2a item 0, 2026-09-29;
 * OFFLINE_SYNC_SPEC.md §1). Every answer read with a signal is kept, so the
 * screen opens the same way in a basement a minute later.
 *
 * With no signal the server is not even tried: the connectivity listener
 * already knows, and a request that waits out its timeout is a technician
 * staring at a spinner in front of a locked kitchen. When the listener still
 * believes there is a signal but a request fails for want of one, the kept
 * copy answers just the same.
 *
 * The read runs again when the signal comes back, so what is on screen
 * becomes the server's own again without anybody asking.
 */
export function useFieldRead<T>(
  key: string,
  fetch: () => Promise<T>,
  fromDays?: (store: LocalStore | null) => Promise<T | null>,
): AsyncState<CachedRead<T>> {
  const { store, online } = useOffline();

  const load = useCallback(
    () =>
      readThrough({
        store,
        key,
        online,
        fetch,
        ...(fromDays === undefined ? {} : { fromDays: () => fromDays(store) }),
        now: () => new Date(),
      }),
    // `fetch` and `fromDays` are the caller's, rebuilt each render; the key
    // names what they read.
    [store, key, online],
  );

  return useAsync(load, [load]);
}
