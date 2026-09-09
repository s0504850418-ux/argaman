import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import { File } from 'expo-file-system';
import NetInfo from '@react-native-community/netinfo';

import { SyncEngine } from '@argaman/offline-core';
import type {
  LocalStore,
  PendingSummary,
  QueuedChange,
  QueuedPhoto,
  SyncReport,
} from '@argaman/offline-core';
import { newClientChangeId, useSession } from '@argaman/mobile-core';
import { TICKET_ATTACHMENTS_BUCKET } from '@argaman/shared-types';

import { openOfflineStore } from '@/lib/sqlite-store';

/**
 * The offline layer, mounted for the length of a session.
 *
 * It owns the sync engine and decides when it runs: on regaining connectivity,
 * after any locally made change, and when the technician asks. Screens never
 * call the engine's drain themselves — a screen that forgot to would leave a
 * technician's work sitting on the phone with nothing to say so.
 *
 * The pending summary is republished after every run because
 * OFFLINE_SYNC_SPEC.md §8 requires the count to be visible wherever ticket or
 * visit data is shown, not tucked behind an icon.
 */

export interface OfflineValue {
  ready: boolean;
  /** True when the encrypted database would not open and memory is standing in. */
  degraded: boolean;
  online: boolean;
  summary: PendingSummary;
  /** The queue itself, for the screens that show what is waiting. */
  changes: QueuedChange[];
  photos: QueuedPhoto[];
  engine: SyncEngine | null;
  /** Sends the queue and the photos, then refreshes the cache. */
  syncNow: () => Promise<SyncReport | null>;
  /** Re-reads the counts after a change was queued. */
  refresh: () => Promise<void>;
  store: LocalStore | null;
}

const EMPTY_SUMMARY: PendingSummary = {
  pendingChanges: 0,
  pendingPhotos: 0,
  failed: 0,
  unacknowledgedConflicts: 0,
};

const OfflineContext = createContext<OfflineValue | null>(null);

export function OfflineProvider({ children }: { children: ReactNode }) {
  const { api, supabase, actor, status } = useSession();

  const [store, setStore] = useState<LocalStore | null>(null);
  const [degraded, setDegraded] = useState(false);
  const [online, setOnline] = useState(true);
  const [summary, setSummary] = useState<PendingSummary>(EMPTY_SUMMARY);
  const [changes, setChanges] = useState<QueuedChange[]>([]);
  const [photos, setPhotos] = useState<QueuedPhoto[]>([]);
  const syncing = useRef(false);

  useEffect(() => {
    let active = true;
    openOfflineStore()
      .then((handle) => {
        if (!active) return;
        setStore(handle.store);
        setDegraded(handle.degraded);
      })
      .catch(() => {
        if (active) setDegraded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const engine = useMemo(
    () =>
      store === null
        ? null
        : new SyncEngine({
            store,
            api,
            now: () => new Date(),
            newId: () => newClientChangeId(),
            // Sync problems are the ones a technician reports as "it did not
            // save", so they are worth having in the log.
            log: (entry) => {
              console.warn('[sync]', JSON.stringify(entry));
            },
          }),
    [store, api],
  );

  const refresh = useCallback(async () => {
    if (engine === null || store === null) return;
    const [nextSummary, nextChanges, nextPhotos] = await Promise.all([
      engine.pendingSummary(),
      store.listChanges(),
      store.listPhotos(),
    ]);
    setSummary(nextSummary);
    setChanges(nextChanges);
    setPhotos(nextPhotos);
  }, [engine, store]);

  /**
   * Sends the queue, then the photos, then refreshes the cache.
   *
   * In that order for a reason: pulling before the queue drains would overwrite
   * the local copy of a change that has not been sent, and the technician would
   * watch their own work disappear.
   */
  const syncNow = useCallback(async (): Promise<SyncReport | null> => {
    if (engine === null || syncing.current) return null;
    syncing.current = true;

    try {
      const report = await engine.drain();

      await engine.uploadPhotos(async (photo) => {
        const { error } = await supabase.storage
          .from(TICKET_ATTACHMENTS_BUCKET)
          .uploadToSignedUrl(photo.uploadPath, photo.uploadToken, new File(photo.localUri), {
            contentType: photo.mimeType,
          });
        if (error !== null) throw new Error(error.message);
      });

      if (!report.sessionRevoked && actor !== null) {
        try {
          await engine.pullWindow(actor.id);
          await engine.purgeExpiredDays();
        } catch {
          // A failed pull is not a failed sync. The queue drained, which is the
          // part that was at risk; the cache refreshes on the next attempt.
        }
      }

      await refresh();
      return report;
    } finally {
      syncing.current = false;
    }
  }, [engine, supabase, actor, refresh]);

  // Connectivity. A technician between two sites passes in and out of coverage
  // repeatedly, so regaining it is the natural moment to try again.
  useEffect(() => {
    const unsubscribe = NetInfo.addEventListener((state) => {
      const reachable = state.isConnected === true && state.isInternetReachable !== false;
      setOnline((wasOnline) => {
        if (reachable && !wasOnline) void syncNow();
        return reachable;
      });
    });
    return unsubscribe;
  }, [syncNow]);

  // A first pass once there is both a store and an identity, so a technician
  // opening the app after a night offline does not have to ask.
  useEffect(() => {
    if (engine === null || status !== 'signed_in' || actor === null) return;
    void syncNow();
  }, [engine, status, actor, syncNow]);

  // Logging out leaves nothing behind (§2, §7).
  useEffect(() => {
    if (status !== 'signed_out' || engine === null) return;
    void engine.wipe().then(() => {
      setSummary(EMPTY_SUMMARY);
      setChanges([]);
      setPhotos([]);
    });
  }, [status, engine]);

  const value = useMemo<OfflineValue>(
    () => ({
      ready: store !== null,
      degraded,
      online,
      summary,
      changes,
      photos,
      engine,
      syncNow,
      refresh,
      store,
    }),
    [store, degraded, online, summary, changes, photos, engine, syncNow, refresh],
  );

  return <OfflineContext.Provider value={value}>{children}</OfflineContext.Provider>;
}

export function useOffline(): OfflineValue {
  const value = useContext(OfflineContext);
  if (value === null) throw new Error('useOffline must be used inside an OfflineProvider');
  return value;
}
