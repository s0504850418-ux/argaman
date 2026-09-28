import type {
  CachedDay,
  CachedRecord,
  ConflictRecord,
  QueuedChange,
  QueuedPhoto,
} from './types.ts';

/**
 * Where the offline layer keeps everything, as a port.
 *
 * On a device this is SQLite with SQLCipher, per OFFLINE_SYNC_SPEC.md §2 —
 * encrypted, not AsyncStorage. The port exists so the sync algorithm can be
 * driven under Node against the real API, which is what §9 asks to be tested;
 * the algorithm is the part that loses a technician's work when it is wrong,
 * and it must not be reachable only through a simulator.
 *
 * Deliberately domain operations rather than a generic SQL surface. A store
 * that took arbitrary SQL would put queue semantics in the caller, where every
 * caller could get the ordering wrong differently.
 *
 * Every method is expected to be atomic per record (§7): a device losing power
 * mid-write recovers either the old value or the new one, never a partial.
 */
export interface LocalStore {
  // --- outbound change queue (§3) ---

  /** Appends to the queue. The store assigns the next sequence number. */
  enqueueChange: (
    change: Omit<QueuedChange, 'sequence' | 'status' | 'attempts' | 'nextAttemptAt' | 'lastError'>,
  ) => Promise<QueuedChange>;
  /** Everything not yet synced, oldest first. Includes failed items, which stay visible. */
  listChanges: () => Promise<QueuedChange[]>;
  updateChange: (id: string, patch: Partial<QueuedChange>) => Promise<void>;
  removeChange: (id: string) => Promise<void>;

  // --- photo queue (§6), independent of the above ---

  enqueuePhoto: (
    photo: Omit<
      QueuedPhoto,
      'status' | 'attempts' | 'nextAttemptAt' | 'lastError' | 'attachmentId'
    >,
  ) => Promise<QueuedPhoto>;
  listPhotos: () => Promise<QueuedPhoto[]>;
  updatePhoto: (id: string, patch: Partial<QueuedPhoto>) => Promise<void>;
  removePhoto: (id: string) => Promise<void>;

  // --- the cached rolling window (§2) ---

  putDay: (day: CachedDay) => Promise<void>;
  getDay: (date: string) => Promise<CachedDay | null>;
  listDays: () => Promise<CachedDay[]>;
  removeDay: (date: string) => Promise<void>;

  // --- the details behind the days (§1, round 2a item 0) ---

  putRecord: (record: CachedRecord) => Promise<void>;
  getRecord: (key: string) => Promise<CachedRecord | null>;
  removeRecord: (key: string) => Promise<void>;

  // --- conflict log (§5) ---

  recordConflict: (conflict: ConflictRecord) => Promise<void>;
  listConflicts: () => Promise<ConflictRecord[]>;
  acknowledgeConflict: (id: string) => Promise<void>;

  /**
   * §2/§7. Wipes everything, unsent work included.
   *
   * Only when nothing is unsent, when the person explicitly chose to discard
   * it, or once the office queue has it (`custody.ts`). Never merely because
   * a session ended.
   */
  clearAll: () => Promise<void>;

  /**
   * §2. Removes what the device keeps for convenience — the cached days and
   * acknowledged conflicts — and leaves the unsent changes, photos and
   * unresolved conflicts exactly as they are. What a session ending does when
   * work is still waiting (§7).
   */
  clearCachedData: () => Promise<void>;
}
