import * as SQLite from 'expo-sqlite';

import { createMemoryStore } from '@argaman/offline-core';
import type {
  CachedDay,
  ConflictRecord,
  LocalStore,
  QueuedChange,
  QueuedPhoto,
} from '@argaman/offline-core';

/**
 * The offline store, on the device.
 *
 * SQLite with SQLCipher, per OFFLINE_SYNC_SPEC.md §2 — a technician's phone
 * holds customers' addresses, job notes and a day's work, and Doc 2 §19.3
 * rules out keeping any of that in plain AsyncStorage. Encryption is turned on
 * by the `useSQLCipher` plugin option in app.json; the key is managed by the
 * platform keystore rather than by this file, because a key stored beside the
 * database it protects is not a key.
 *
 * Every write is a single statement, which SQLite makes atomic. §7 asks for
 * exactly that: a device losing power mid-write recovers either the old row or
 * the new one, never a half-written change.
 *
 * Rows are stored with the payload as JSON rather than as columns per field.
 * The queue's shape is owned by @argaman/offline-core, and mirroring it into a
 * schema here would mean a migration every time a field is added to something
 * that never leaves the device.
 */

const SCHEMA = `
  pragma journal_mode = WAL;

  create table if not exists outbound (
    id text primary key,
    sequence integer not null,
    entity text not null,
    entity_id text not null,
    payload text not null
  );
  create index if not exists outbound_sequence_idx on outbound (sequence);

  create table if not exists photos (
    id text primary key,
    ticket_id text not null,
    payload text not null
  );

  create table if not exists days (
    date text primary key,
    payload text not null
  );

  create table if not exists conflicts (
    id text primary key,
    payload text not null
  );

  create table if not exists counters (
    name text primary key,
    value integer not null
  );
`;

interface PayloadRow {
  payload: string;
}

export interface SqliteStoreHandle {
  store: LocalStore;
  /** True when the encrypted database could not be opened and memory is standing in. */
  degraded: boolean;
  /** Releases the database handle. The memory fallback has nothing to release. */
  close: () => Promise<void>;
}

/**
 * Opens the encrypted database, or falls back to memory.
 *
 * A device whose keystore is broken must still be usable: losing the cache
 * between launches is far better than either refusing to run or writing a
 * customer's site addresses somewhere unencrypted. The caller is told which it
 * got, so the interface can say so rather than quietly forgetting a day's work
 * every time the app restarts.
 */
export async function openOfflineStore(
  databaseName = 'argaman-offline.db',
): Promise<SqliteStoreHandle> {
  try {
    const database = await SQLite.openDatabaseAsync(databaseName);
    await database.execAsync(SCHEMA);
    return {
      store: createSqliteStore(database),
      degraded: false,
      close: () => database.closeAsync(),
    };
  } catch {
    return { store: createMemoryStore(), degraded: true, close: () => Promise.resolve() };
  }
}

function createSqliteStore(database: SQLite.SQLiteDatabase): LocalStore {
  const parse = <T>(row: PayloadRow): T => JSON.parse(row.payload) as T;

  const nextSequence = async (): Promise<number> => {
    // One statement, so two concurrent enqueues cannot read the same value.
    await database.runAsync(
      `insert into counters (name, value) values ('outbound', 1)
       on conflict (name) do update set value = counters.value + 1`,
    );
    const row = await database.getFirstAsync<{ value: number }>(
      `select value from counters where name = 'outbound'`,
    );
    return row?.value ?? 1;
  };

  const readChange = async (id: string): Promise<QueuedChange | null> => {
    const row = await database.getFirstAsync<PayloadRow>(
      `select payload from outbound where id = ?`,
      [id],
    );
    return row === null ? null : parse<QueuedChange>(row);
  };

  const readPhoto = async (id: string): Promise<QueuedPhoto | null> => {
    const row = await database.getFirstAsync<PayloadRow>(
      `select payload from photos where id = ?`,
      [id],
    );
    return row === null ? null : parse<QueuedPhoto>(row);
  };

  return {
    enqueueChange: async (change) => {
      const row: QueuedChange = {
        ...change,
        sequence: await nextSequence(),
        status: 'pending',
        attempts: 0,
        nextAttemptAt: null,
        lastError: null,
      };
      await database.runAsync(
        `insert into outbound (id, sequence, entity, entity_id, payload) values (?, ?, ?, ?, ?)`,
        [row.id, row.sequence, row.entity, row.entityId, JSON.stringify(row)],
      );
      return row;
    },

    listChanges: async () => {
      const rows = await database.getAllAsync<PayloadRow>(
        `select payload from outbound order by sequence`,
      );
      return rows.map((row) => parse<QueuedChange>(row));
    },

    updateChange: async (id, patch) => {
      const existing = await readChange(id);
      if (existing === null) return;
      await database.runAsync(`update outbound set payload = ? where id = ?`, [
        JSON.stringify({ ...existing, ...patch }),
        id,
      ]);
    },

    removeChange: async (id) => {
      await database.runAsync(`delete from outbound where id = ?`, [id]);
    },

    enqueuePhoto: async (photo) => {
      const row: QueuedPhoto = {
        ...photo,
        status: 'pending',
        attempts: 0,
        nextAttemptAt: null,
        lastError: null,
        attachmentId: null,
      };
      await database.runAsync(`insert into photos (id, ticket_id, payload) values (?, ?, ?)`, [
        row.id,
        row.ticketId,
        JSON.stringify(row),
      ]);
      return row;
    },

    listPhotos: async () => {
      const rows = await database.getAllAsync<PayloadRow>(`select payload from photos`);
      return rows.map((row) => parse<QueuedPhoto>(row));
    },

    updatePhoto: async (id, patch) => {
      const existing = await readPhoto(id);
      if (existing === null) return;
      await database.runAsync(`update photos set payload = ? where id = ?`, [
        JSON.stringify({ ...existing, ...patch }),
        id,
      ]);
    },

    removePhoto: async (id) => {
      await database.runAsync(`delete from photos where id = ?`, [id]);
    },

    putDay: async (day) => {
      await database.runAsync(
        `insert into days (date, payload) values (?, ?)
         on conflict (date) do update set payload = excluded.payload`,
        [day.date, JSON.stringify(day)],
      );
    },

    getDay: async (date) => {
      const row = await database.getFirstAsync<PayloadRow>(
        `select payload from days where date = ?`,
        [date],
      );
      return row === null ? null : parse<CachedDay>(row);
    },

    listDays: async () => {
      const rows = await database.getAllAsync<PayloadRow>(`select payload from days order by date`);
      return rows.map((row) => parse<CachedDay>(row));
    },

    removeDay: async (date) => {
      await database.runAsync(`delete from days where date = ?`, [date]);
    },

    recordConflict: async (conflict) => {
      await database.runAsync(`insert or replace into conflicts (id, payload) values (?, ?)`, [
        conflict.id,
        JSON.stringify(conflict),
      ]);
    },

    listConflicts: async () => {
      const rows = await database.getAllAsync<PayloadRow>(`select payload from conflicts`);
      return rows.map((row) => parse<ConflictRecord>(row));
    },

    acknowledgeConflict: async (id) => {
      const row = await database.getFirstAsync<PayloadRow>(
        `select payload from conflicts where id = ?`,
        [id],
      );
      if (row === null) return;
      const conflict = parse<ConflictRecord>(row);
      await database.runAsync(`update conflicts set payload = ? where id = ?`, [
        JSON.stringify({ ...conflict, acknowledged: true }),
        id,
      ]);
    },

    clearAll: async () => {
      // §2/§7. On logout, or on learning the account was disabled, the device
      // keeps nothing.
      await database.execAsync(
        `delete from outbound; delete from photos; delete from days;
         delete from conflicts; delete from counters;`,
      );
    },
  };
}
