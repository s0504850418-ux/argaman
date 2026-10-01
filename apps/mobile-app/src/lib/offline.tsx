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
import { AppState } from 'react-native';
import { File } from 'expo-file-system';
import NetInfo from '@react-native-community/netinfo';

import { accessTokenSubject, submitOfflineReconciliation } from '@argaman/api-client';
import {
  PHOTO_UPLOAD_TIMEOUT_MS,
  SyncEngine,
  countUnsent,
  createMemoryStore,
  disposeOnSessionEnd,
  guardPhotoUpload,
  handOffOtherOwnersWork,
  prefetchWindowDetails,
  readUnsentWork,
  runSyncPass,
} from '@argaman/offline-core';
import type {
  LocalStore,
  PendingSummary,
  QueuedChange,
  QueuedPhoto,
  SessionEndDisposal,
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

/**
 * The changes' report plus how many photo uploads landed in the same pass, so
 * a screen that queued a photo can tell a delivered save ("נשמר ✓") from one
 * still waiting on the phone.
 */
export interface AppSyncReport extends SyncReport {
  photosUploaded: number;
}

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
  syncNow: () => Promise<AppSyncReport | null>;
  /** Re-reads the counts after a change was queued. */
  refresh: () => Promise<void>;
  store: LocalStore | null;
  /** Items that would stay behind if the session ended now. */
  unsentCount: () => Promise<number>;
  /**
   * Ends the session. Unsent work is sealed on the phone for this person unless
   * `discardUnsent` says, explicitly, to delete it (§7).
   */
  endSession: (options: { everywhere: boolean; discardUnsent: boolean }) => Promise<void>;
}

/**
 * How long one sync request may take before it is abandoned (a status change,
 * a checklist entry, a photo record, a day of the schedule). Every one of them
 * is small; half a minute is a request that is not coming back, not a slow one.
 */
const SYNC_REQUEST_TIMEOUT_MS = 30_000;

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
  const {
    api,
    supabase,
    actor,
    status,
    authUserId,
    identitySource,
    signOut,
    signOutEverywhere,
    displayAs,
  } = useSession();

  // Display mode (finding 20) is live-only by the owner's own words: while
  // a mask is on, the offline layer is off, so nothing of the displayed
  // user ever enters this device's store and nothing mixes with the
  // owner's. The sync machinery itself is untouched.
  const enabled = offlineEnabledFor(actor) && displayAs === null;

  const [opened, setOpened] = useState<OpenStore | null>(null);
  // The handle the lifecycle acts on. State is what renders; the ref is what a
  // queued step reads, so it never acts on a handle a render has moved past.
  const openedRef = useRef<OpenStore | null>(null);
  // Open, wipe and close, one at a time and in the order they were asked for.
  const lifecycle = useRef<Promise<void>>(Promise.resolve());
  const [online, setOnline] = useState(true);
  // What the connectivity listener said last, for the callbacks that must not
  // wait for a render to learn it.
  const onlineRef = useRef(true);
  const [summary, setSummary] = useState<PendingSummary>(EMPTY_SUMMARY);
  const [changes, setChanges] = useState<QueuedChange[]>([]);
  const [photos, setPhotos] = useState<QueuedPhoto[]>([]);
  const syncing = useRef(false);
  // Set only by an explicit discard, read once by the session-end step.
  const discardOnEnd = useRef(false);
  // The person whose sign-in has already handed other people's work over.
  const handedOffFor = useRef<string | null>(null);
  // The next sync reads every detail of the window again, not only what has
  // gone stale: the first of a sign-in, the one after the signal comes back,
  // the one after the app comes back to the front (round 2a item 0.ב).
  const forcePrefetch = useRef(true);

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
        if (!handle.degraded) {
          // So the phone knows this person's file exists after they leave.
          await module.ownerRegistry.remember(owner).catch(() => undefined);
        }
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

  // Whose queue the engine below drains: the person the store was opened for.
  const storeOwner = store === null ? null : (opened?.ownerAuthUserId ?? null);

  const engine = useMemo(
    () =>
      store === null || storeOwner === null
        ? null
        : new SyncEngine({
            store,
            // With a deadline: a request that never answers is abandoned as a
            // network failure and retried later under the same idempotency
            // key, instead of holding every later sync behind it for as long
            // as the app stays open.
            //
            // And bound to the queue's owner: the session's client reads
            // whoever is signed in now, so a sign-out and someone else's
            // sign-in during a drain sent the rest of this person's queue
            // under the other person's name. A token that is not this
            // person's is withheld, the server answers UNAUTHENTICATED, and
            // the drain stops with the rest sealed (DECISIONS.md §23).
            //
            // The screens keep the session's client as it is.
            api: api
              .withTimeout(SYNC_REQUEST_TIMEOUT_MS)
              .withTokenGuard((token) => accessTokenSubject(token) === storeOwner),
            now: () => new Date(),
            newId: () => newClientChangeId(),
            // Sync problems are the ones a technician reports as "it did not
            // save", so they are worth having in the log.
            log: (entry) => {
              console.warn('[sync]', JSON.stringify(entry));
            },
          }),
    [store, storeOwner, api],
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
   * Registers the photos' records, sends the queue, then the photos' bytes,
   * then refreshes the cache (`runSyncPass`, `@argaman/offline-core`).
   *
   * In that order for a reason: a `done` needs its photo's record on the
   * server first; pulling before the queue drains would overwrite the local
   * copy of a change that has not been sent, and the technician would watch
   * their own work disappear.
   */
  const syncNow = useCallback(async (): Promise<AppSyncReport | null> => {
    if (engine === null || syncing.current) return null;
    // With no signal the queue waits for the radio (round 2a item 0): a
    // request sent from a basement cannot succeed, and each failure pushed the
    // next automatic try further off. The change is already safe on the phone.
    if (!onlineRef.current) {
      await refresh();
      return null;
    }
    syncing.current = true;

    try {
      // The uploader is guarded (`@argaman/offline-core`, photo-upload.ts):
      // abandoned at a deadline so a stalled upload cannot hold this pass and
      // every later one, and an object already at the key — this photo's own
      // bytes from an attempt whose confirmation was lost — counts as
      // delivered.
      const { changes: report, photos: photoReport } = await runSyncPass(
        engine,
        guardPhotoUpload(
          (photo) =>
            supabase.storage
              .from(TICKET_ATTACHMENTS_BUCKET)
              .uploadToSignedUrl(photo.uploadPath, photo.uploadToken, new File(photo.localUri), {
                contentType: photo.mimeType,
              }),
          { timeoutMs: PHOTO_UPLOAD_TIMEOUT_MS },
        ),
      );

      if (!report.sessionRevoked && actor !== null) {
        try {
          await engine.pullWindow(actor.id);
          await engine.purgeExpiredDays();
        } catch {
          // A failed pull is not a failed sync. The queue drained, which is the
          // part that was at risk; the cache refreshes on the next attempt.
        }
        /*
         * Everything behind the days, kept before the signal goes (owner
         * instruction, round 2a item 0.ב; OFFLINE_SYNC_SPEC.md §1–§2): each
         * visit of the window, its checklists, its tickets and their
         * attachments, the checklist templates and the maintenance catalog —
         * so a technician who walks into a basement finds the visit they never
         * opened. Only what has gone stale, unless this sync is one that reads
         * it all again.
         */
        if (store !== null) {
          const force = forcePrefetch.current;
          try {
            const prefetched = await prefetchWindowDetails({
              store,
              api: api.withTimeout(SYNC_REQUEST_TIMEOUT_MS),
              now: () => new Date(),
              force,
            });
            if (force && !prefetched.interrupted) forcePrefetch.current = false;
          } catch {
            // The details refresh on the next sync; the days are already kept.
          }
        }
      }

      await refresh();
      return { ...report, photosUploaded: photoReport.uploaded };
    } finally {
      syncing.current = false;
    }
  }, [engine, supabase, actor, refresh, store, api]);

  /**
   * A sync the moment the backoff was waiting for: the signal coming back, or
   * the app coming back to the front (OFFLINE_SYNC_SPEC.md §4 step 1). Every
   * waiting item is due at once, so the work goes when the network does.
   */
  const resumeSync = useCallback(async (): Promise<void> => {
    if (engine !== null) await engine.clearBackoff().catch(() => undefined);
    await syncNow();
  }, [engine, syncNow]);

  // Connectivity. A technician between two sites passes in and out of coverage
  // repeatedly, so regaining it is the natural moment to try again. Nobody
  // else has a queue to drain, so nobody else listens.
  useEffect(() => {
    if (!enabled) return;

    const unsubscribe = NetInfo.addEventListener((state) => {
      const reachable = state.isConnected === true && state.isInternetReachable !== false;
      const wasOnline = onlineRef.current;
      onlineRef.current = reachable;
      setOnline(reachable);
      if (reachable && !wasOnline) {
        forcePrefetch.current = true;
        void resumeSync();
      }
    });
    return unsubscribe;
  }, [enabled, resumeSync]);

  // Every return of the app to the front, with a signal, is a sync that reads
  // the window's details again (round 2a item 0.ב: "בכל פתיחה עם רשת").
  useEffect(() => {
    if (!enabled) return;
    const subscription = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return;
      forcePrefetch.current = true;
      if (onlineRef.current) void resumeSync();
    });
    return () => {
      subscription.remove();
    };
  }, [enabled, resumeSync]);

  // A first pass once there is a store, an identity and a network, so a
  // technician opening the app after a night offline does not have to ask.
  // With no network the queue waits for the radio rather than spending its
  // retries on a basement.
  useEffect(() => {
    if (engine === null || status !== 'signed_in' || actor === null || !online) return;
    void syncNow();
  }, [engine, status, actor, online, syncNow]);

  /*
   * Leaving takes the cache and never, silently, the work (§2, §7; QA M5).
   *
   * The session ending — sign-out, a revoked token, a remote disable discovered
   * on the next request, a role that is no longer a field role — clears the
   * identity. The cached days go. Unsent changes, photos and unresolved
   * conflicts stay sealed in this person's own database unless they explicitly
   * chose to discard them; only an empty or discarded database is deleted.
   */
  useEffect(() => {
    if (enabled || opened === null) return;

    void runInOrder(async () => {
      const handle = openedRef.current;
      if (handle === null) return;
      const discard = discardOnEnd.current;
      discardOnEnd.current = false;

      let disposal: SessionEndDisposal = 'sealed';
      try {
        disposal = (await disposeOnSessionEnd(handle.store, { discardUnsent: discard })).disposal;
      } catch {
        // Nothing was removed that is not accounted for: a failed seal leaves
        // the rows as they were, and the next open is this person's or goes
        // through the hand-over.
      }
      await handle.close().catch(() => {
        // A handle that will not close is abandoned.
      });
      if (disposal === 'wiped' && !handle.degraded) {
        try {
          const module = await import('@/lib/sqlite-store');
          await module.removeOfflineDatabase(handle.ownerAuthUserId);
          await module.ownerRegistry.forget(handle.ownerAuthUserId);
        } catch {
          // An empty file left behind holds nothing.
        }
      }
      adopt(null);
      setSummary(EMPTY_SUMMARY);
      setChanges([]);
      setPhotos([]);
    });
  }, [enabled, opened, runInOrder, adopt]);

  /*
   * Somebody else's sealed work, handed to the office (§7).
   *
   * Once a person's identity is confirmed by the server and there is a
   * network, every other person's database on this phone is opened, its unsent
   * work sent to the office reconciliation queue, and only then removed. The
   * person signed in sees none of it. A failure keeps it for the next sign-in
   * or reconnect. Any employee may hand work over; a customer's session never
   * touches it.
   */
  useEffect(() => {
    if (status !== 'signed_in' || identitySource !== 'server' || authUserId === null) return;
    if (actor?.actor_type !== 'employee' || !online) return;
    if (handedOffFor.current === authUserId) return;
    handedOffFor.current = authUserId;
    const current = authUserId;

    void runInOrder(async () => {
      try {
        const module = await import('@/lib/sqlite-store');
        const report = await handOffOtherOwnersWork({
          currentAuthUserId: current,
          owners: () => module.ownerRegistry.list(),
          open: (owner) => module.openSealedStore(owner),
          submit: async (owner, items) => {
            await submitOfflineReconciliation(api, { original_auth_user_id: owner, items });
          },
          forget: async (owner) => {
            await module.removeOfflineDatabase(owner);
            await module.ownerRegistry.forget(owner);
          },
        });
        if (report.kept.length > 0) handedOffFor.current = null;
        if (report.handedOver.length > 0 || report.kept.length > 0) {
          console.warn(
            '[custody]',
            JSON.stringify({ handed_over: report.handedOver.length, kept: report.kept.length }),
          );
        }
      } catch {
        handedOffFor.current = null;
      }
    });
  }, [status, identitySource, authUserId, actor, online, api, runInOrder]);

  const unsentCount = useCallback(async (): Promise<number> => {
    if (store === null) return 0;
    return countUnsent(await readUnsentWork(store));
  }, [store]);

  const endSession = useCallback(
    async (options: { everywhere: boolean; discardUnsent: boolean }) => {
      discardOnEnd.current = options.discardUnsent;
      try {
        await (options.everywhere ? signOutEverywhere() : signOut());
      } catch (error: unknown) {
        discardOnEnd.current = false;
        throw error;
      }
    },
    [signOut, signOutEverywhere],
  );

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
      unsentCount,
      endSession,
    }),
    [
      enabled,
      store,
      degraded,
      online,
      summary,
      changes,
      photos,
      engine,
      syncNow,
      refresh,
      unsentCount,
      endSession,
    ],
  );

  return <OfflineContext.Provider value={value}>{children}</OfflineContext.Provider>;
}

export function useOffline(): OfflineValue {
  const value = useContext(OfflineContext);
  if (value === null) throw new Error('useOffline must be used inside an OfflineProvider');
  return value;
}
