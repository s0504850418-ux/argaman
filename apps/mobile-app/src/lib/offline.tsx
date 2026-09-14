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

import { SyncEngine, createMemoryStore } from '@argaman/offline-core';
import type {
  LocalStore,
  PendingSummary,
  QueuedChange,
  QueuedPhoto,
  SyncReport,
} from '@argaman/offline-core';
import {
  newClientChangeId,
  offlineEnabledFor,
  storeVisibleTo,
  useSession,
} from '@argaman/mobile-core';
import { TICKET_ATTACHMENTS_BUCKET } from '@argaman/shared-types';

/**
 * The offline layer, mounted for the length of the application and alive only
 * for a field-role session.
 *
 * DECISIONS.md section 18: the encrypted store and the sync engine are
 * initialised for a technician or a senior technician and for nobody else. The
 * provider is therefore in two states. For a field role it owns the engine and
 * decides when it runs — on regaining connectivity, after any locally made
 * change, and when the technician asks. For everyone else it holds nothing:
 * no store is opened, the store module is never even loaded, no connectivity
 * listener is registered, and every value below is empty.
 *
 * The gate is the resolved identity from `GET /me`, not anything on the
 * device, so a customer's phone never carries an encrypted database it has no
 * use for, and a technician's opens one only once the server has said who
 * they are.
 *
 * The store is bound to a person, not only to a role (QA finding D4). It is
 * opened for one auth user, the database itself records that user and wipes
 * on a mismatch, and a screen is handed the store only while it is open for
 * exactly the auth user now signed in. Opening, wiping and closing run one at
 * a time, so a second technician signing in while the first one's wipe is
 * still running waits for it rather than reading through it.
 *
 * The pending summary is republished after every run because
 * OFFLINE_SYNC_SPEC.md §8 requires the count to be visible wherever ticket or
 * visit data is shown, not tucked behind an icon.
 */

export interface OfflineValue {
  /** True for a field-role session. False means every other field is inert. */
  enabled: boolean;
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

interface OpenStore {
  store: LocalStore;
  /** The auth user the store was opened for. */
  ownerAuthUserId: string;
  degraded: boolean;
  close: () => Promise<void>;
}

const OfflineContext = createContext<OfflineValue | null>(null);

export function OfflineProvider({ children }: { children: ReactNode }) {
  const { api, supabase, actor, status, authUserId } = useSession();

  const enabled = offlineEnabledFor(actor);

  const [opened, setOpened] = useState<OpenStore | null>(null);
  // The handle the lifecycle acts on. State is what renders; the ref is what a
  // queued step reads, so it never acts on a handle a render has moved past.
  const openedRef = useRef<OpenStore | null>(null);
  // Open, wipe and close, one at a time and in the order they were asked for.
  const lifecycle = useRef<Promise<void>>(Promise.resolve());
  const [online, setOnline] = useState(true);
  const [summary, setSummary] = useState<PendingSummary>(EMPTY_SUMMARY);
  const [changes, setChanges] = useState<QueuedChange[]>([]);
  const [photos, setPhotos] = useState<QueuedPhoto[]>([]);
  const syncing = useRef(false);

  const runInOrder = useCallback((step: () => Promise<void>) => {
    const next = lifecycle.current.then(step, step);
    lifecycle.current = next.catch(() => undefined);
    return next;
  }, []);

  const adopt = useCallback((handle: OpenStore | null) => {
    openedRef.current = handle;
    setOpened(handle);
  }, []);

  // Null whenever the open handle is not this person's: between one user's
  // sign-out and the next user's open, nothing is shown.
  const store = storeVisibleTo({ enabled, authUserId, opened });
  const degraded = store === null ? false : (opened?.degraded ?? false);

  /*
   * Opening the store, lazily.
   *
   * The store module is imported here rather than at the top of the file, so
   * `expo-sqlite` and the schema behind it are not evaluated until a field
   * role has actually signed in. The native module is linked into the one
   * binary either way — a single application cannot avoid that — but nothing
   * opens a database, encrypted or otherwise, for anyone else.
   */
  useEffect(() => {
    if (!enabled || authUserId === null) return;
    if (opened !== null && opened.ownerAuthUserId === authUserId) return;

    let active = true;
    const owner = authUserId;

    void runInOrder(async () => {
      if (!active) return;
      const current = openedRef.current;
      if (current !== null && current.ownerAuthUserId === owner) return;

      if (current !== null) {
        // Somebody else's handle. It is closed, not trusted; the open below
        // compares the owner recorded in the database and wipes on a mismatch,
        // so this person never reads the last one's rows even if the last
        // one's wipe never ran.
        await current.close().catch(() => undefined);
        adopt(null);
      }

      let handle: OpenStore;
      try {
        const module = await import('@/lib/sqlite-store');
        handle = await module.openOfflineStore(owner);
      } catch {
        // Neither the module nor its own fallback could be had. The screens
        // show the degraded state; a technician still sees the server's answer.
        handle = {
          store: createMemoryStore(),
          ownerAuthUserId: owner,
          degraded: true,
          close: () => Promise.resolve(),
        };
      }

      if (!active) {
        await handle.close().catch(() => undefined);
        return;
      }
      adopt(handle);
    });

    return () => {
      active = false;
    };
  }, [enabled, authUserId, opened, runInOrder, adopt]);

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
  // repeatedly, so regaining it is the natural moment to try again. Nobody
  // else has a queue to drain, so nobody else listens.
  useEffect(() => {
    if (!enabled) return;

    const unsubscribe = NetInfo.addEventListener((state) => {
      const reachable = state.isConnected === true && state.isInternetReachable !== false;
      setOnline((wasOnline) => {
        if (reachable && !wasOnline) void syncNow();
        return reachable;
      });
    });
    return unsubscribe;
  }, [enabled, syncNow]);

  // A first pass once there is a store, an identity and a network, so a
  // technician opening the app after a night offline does not have to ask.
  // With no network the queue waits for the radio rather than spending its
  // retries on a basement.
  useEffect(() => {
    if (engine === null || status !== 'signed_in' || actor === null || !online) return;
    void syncNow();
  }, [engine, status, actor, online, syncNow]);

  /*
   * Leaving leaves nothing behind (§2, §7).
   *
   * The session ending — sign-out, or a remote disable discovered on the next
   * request — clears the identity, and an identity that is no longer a field
   * role has no business holding a cache. The store is wiped, closed and
   * dropped; the next field-role session opens a fresh one.
   */
  useEffect(() => {
    if (enabled || opened === null) return;

    void runInOrder(async () => {
      const handle = openedRef.current;
      if (handle === null) return;
      try {
        await handle.store.clearAll();
      } catch {
        // If the wipe does not happen — it fails, or the app is killed first —
        // the next open for anyone else still finds this person recorded as
        // the owner and wipes before handing the store out. For this same
        // person the rows are their own.
      }
      await handle.close().catch(() => {
        // A handle that will not close is abandoned.
      });
      adopt(null);
      setSummary(EMPTY_SUMMARY);
      setChanges([]);
      setPhotos([]);
    });
  }, [enabled, opened, runInOrder, adopt]);

  const value = useMemo<OfflineValue>(
    () => ({
      enabled,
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
    [enabled, store, degraded, online, summary, changes, photos, engine, syncNow, refresh],
  );

  return <OfflineContext.Provider value={value}>{children}</OfflineContext.Provider>;
}

export function useOffline(): OfflineValue {
  const value = useContext(OfflineContext);
  if (value === null) throw new Error('useOffline must be used inside an OfflineProvider');
  return value;
}
