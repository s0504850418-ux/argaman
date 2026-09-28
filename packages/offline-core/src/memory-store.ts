import type { LocalStore } from './store.ts';
import type {
  CachedDay,
  CachedRecord,
  ConflictRecord,
  QueuedChange,
  QueuedPhoto,
} from './types.ts';

/**
 * A `LocalStore` held in memory.
 *
 * Two jobs. It is what the sync tests drive, so the algorithm can be exercised
 * against the real API under Node; and it is the fallback on a device whose
 * secure database will not open, where losing the cache is far better than
 * writing a customer's site addresses somewhere unencrypted.
 *
 * Records are copied in and out. A caller that mutated a returned object would
 * otherwise be editing the store, which is not something SQLite would let it
 * do, and a test that passes only because of that would be proving nothing.
 */
export function createMemoryStore(): LocalStore {
  const changes = new Map<string, QueuedChange>();
  const photos = new Map<string, QueuedPhoto>();
  const days = new Map<string, CachedDay>();
  const records = new Map<string, CachedRecord>();
  const conflicts = new Map<string, ConflictRecord>();
  let sequence = 0;

  const copy = <T>(value: T): T => structuredClone(value);

  return {
    enqueueChange: (change) => {
      sequence += 1;
      const row: QueuedChange = {
        ...copy(change),
        sequence,
        status: 'pending',
        attempts: 0,
        nextAttemptAt: null,
        lastError: null,
      };
      changes.set(row.id, row);
      return Promise.resolve(copy(row));
    },

    listChanges: () =>
      Promise.resolve(
        [...changes.values()].sort((left, right) => left.sequence - right.sequence).map(copy),
      ),

    updateChange: (id, patch) => {
      const existing = changes.get(id);
      if (existing !== undefined) changes.set(id, { ...existing, ...copy(patch) });
      return Promise.resolve();
    },

    removeChange: (id) => {
      changes.delete(id);
      return Promise.resolve();
    },

    enqueuePhoto: (photo) => {
      const row: QueuedPhoto = {
        ...copy(photo),
        status: 'pending',
        attempts: 0,
        nextAttemptAt: null,
        lastError: null,
        attachmentId: null,
      };
      photos.set(row.id, row);
      return Promise.resolve(copy(row));
    },

    listPhotos: () => Promise.resolve([...photos.values()].map(copy)),

    updatePhoto: (id, patch) => {
      const existing = photos.get(id);
      if (existing !== undefined) photos.set(id, { ...existing, ...copy(patch) });
      return Promise.resolve();
    },

    removePhoto: (id) => {
      photos.delete(id);
      return Promise.resolve();
    },

    putDay: (day) => {
      days.set(day.date, copy(day));
      return Promise.resolve();
    },

    getDay: (date) => Promise.resolve(days.has(date) ? copy(days.get(date)!) : null),

    listDays: () =>
      Promise.resolve(
        [...days.values()].sort((left, right) => (left.date < right.date ? -1 : 1)).map(copy),
      ),

    removeDay: (date) => {
      days.delete(date);
      return Promise.resolve();
    },

    putRecord: (record) => {
      records.set(record.key, copy(record));
      return Promise.resolve();
    },

    getRecord: (key) => Promise.resolve(records.has(key) ? copy(records.get(key)!) : null),

    removeRecord: (key) => {
      records.delete(key);
      return Promise.resolve();
    },

    recordConflict: (conflict) => {
      conflicts.set(conflict.id, copy(conflict));
      return Promise.resolve();
    },

    listConflicts: () => Promise.resolve([...conflicts.values()].map(copy)),

    acknowledgeConflict: (id) => {
      const existing = conflicts.get(id);
      if (existing !== undefined) conflicts.set(id, { ...existing, acknowledged: true });
      return Promise.resolve();
    },

    clearCachedData: () => {
      days.clear();
      records.clear();
      for (const [id, conflict] of conflicts) {
        if (conflict.acknowledged) conflicts.delete(id);
      }
      return Promise.resolve();
    },

    clearAll: () => {
      changes.clear();
      photos.clear();
      days.clear();
      records.clear();
      conflicts.clear();
      sequence = 0;
      return Promise.resolve();
    },
  };
}
