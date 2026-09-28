import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import * as SQLite from 'expo-sqlite';

import {
  DATABASE_KEY_VAULT_NAME,
  OFFLINE_OWNERS_VAULT_NAME,
  OfflineDatabaseError,
  createOwnerRegistry,
  offlineDatabaseName,
  openEncryptedDatabase,
  wipeOfflineData,
} from '@argaman/mobile-core';
import type {
  DatabaseDriver,
  KeyVault,
  OfflineDatabaseFailure,
  SqlConnection,
} from '@argaman/mobile-core';
import { createMemoryStore } from '@argaman/offline-core';
import type {
  CachedDay,
  CachedRecord,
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
 * rules out keeping any of that in plain AsyncStorage.
 *
 * **Encryption is not automatic.** The `useSQLCipher` plugin option in app.json
 * links SQLCipher into the binary and encrypts nothing on its own: a database
 * is encrypted only once `PRAGMA key` is issued on its connection. That is done
 * by `openEncryptedDatabase` (`@argaman/mobile-core`, `offline-database.ts`) —
 * a random 256-bit key made once and kept only in the secure keystore, applied
 * before the schema or any row is touched, with a build lacking SQLCipher
 * refused rather than trusted. Until QA finding D3 this file claimed the
 * keystore managed a key; nothing did, and the database was written in the
 * clear. This file now supplies only the native pieces — the driver, the
 * keystore, the random source — and the queries the store is made of.
 *
 * Each person has their own database file, bound to their auth user, and the
 * registry below lists whose files are on the phone (QA findings D4 and M5):
 * one person's unsent work is never wiped to open another's store, and never
 * shown to them.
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

interface PayloadRow {
  payload: string;
}

export interface SqliteStoreHandle {
  store: LocalStore;
  /** The auth user this store was opened for. Screens get it only while that user is signed in. */
  ownerAuthUserId: string;
  /** True when the encrypted database could not be opened and memory is standing in. */
  degraded: boolean;
  /** Why, when degraded. A reason code; never the key. */
  degradedReason: OfflineDatabaseFailure | null;
  /** Releases the database handle. The memory fallback has nothing to release. */
  close: () => Promise<void>;
}

/*
 * The keystore entry for the database key.
 *
 * SecureStore directly, not the session store's chunked wrapper: that wrapper
 * falls back to memory when the keystore fails, and a key living only in
 * memory would encrypt today's database with a key gone at the next launch.
 * Here a keystore failure is a failure, and the store degrades to memory
 * visibly instead. Kept off iCloud Keychain and unreadable while locked.
 */
const KEYCHAIN_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

const keystore: KeyVault = {
  read: () => SecureStore.getItemAsync(DATABASE_KEY_VAULT_NAME, KEYCHAIN_OPTIONS),
  write: (key) => SecureStore.setItemAsync(DATABASE_KEY_VAULT_NAME, key, KEYCHAIN_OPTIONS),
};

const driver: DatabaseDriver = {
  open: async (name) => {
    const database = await SQLite.openDatabaseAsync(name);
    return {
      execAsync: (sql) => database.execAsync(sql),
      getFirstAsync: <T>(sql: string, params: readonly (string | number | null)[] = []) =>
        database.getFirstAsync<T>(sql, [...params]),
      getAllAsync: <T>(sql: string, params: readonly (string | number | null)[] = []) =>
        database.getAllAsync<T>(sql, [...params]),
      runAsync: async (sql, params = []) => {
        await database.runAsync(sql, [...params]);
      },
      closeAsync: () => database.closeAsync(),
    };
  },
  remove: (name) => SQLite.deleteDatabaseAsync(name),
};

/**
 * Opens the encrypted database for this auth user, or falls back to memory.
 *
 * A device whose keystore is broken, or a build without SQLCipher, must still
 * be usable: losing the cache between launches is far better than either
 * refusing to run or writing a customer's site addresses somewhere
 * unencrypted. The caller is told which it got, so the interface can say so
 * rather than quietly forgetting a day's work every time the app restarts.
 */
/** Whose sealed databases are on this phone. Ids only. */
export const ownerRegistry = createOwnerRegistry({
  read: () => SecureStore.getItemAsync(OFFLINE_OWNERS_VAULT_NAME, KEYCHAIN_OPTIONS),
  write: (value) => SecureStore.setItemAsync(OFFLINE_OWNERS_VAULT_NAME, value, KEYCHAIN_OPTIONS),
});

/** Deletes a person's database file. Only once it holds nothing they have not sent or chosen to discard. */
export async function removeOfflineDatabase(ownerAuthUserId: string): Promise<void> {
  await SQLite.deleteDatabaseAsync(offlineDatabaseName(ownerAuthUserId));
}

/**
 * Opens another person's sealed database to hand it over, or refuses.
 *
 * Unlike `openOfflineStore` there is no memory fallback: handing over an empty
 * stand-in would report success and then forget the real file.
 */
export async function openSealedStore(
  ownerAuthUserId: string,
): Promise<{ store: LocalStore; close: () => Promise<void> }> {
  const opened = await openEncryptedDatabase({
    driver,
    vault: keystore,
    randomBytes: (count) => Crypto.getRandomBytesAsync(count),
    name: offlineDatabaseName(ownerAuthUserId),
    ownerAuthUserId,
  });
  return {
    store: createSqliteStore(opened.connection),
    close: () => opened.connection.closeAsync(),
  };
}

export async function openOfflineStore(
  ownerAuthUserId: string,
  databaseName = offlineDatabaseName(ownerAuthUserId),
): Promise<SqliteStoreHandle> {
  try {
    const opened = await openEncryptedDatabase({
      driver,
      vault: keystore,
      randomBytes: (count) => Crypto.getRandomBytesAsync(count),
      name: databaseName,
      ownerAuthUserId,
    });
    return {
      store: createSqliteStore(opened.connection),
      ownerAuthUserId,
      degraded: false,
      degradedReason: null,
      close: () => opened.connection.closeAsync(),
    };
  } catch (error: unknown) {
    return {
      store: createMemoryStore(),
      ownerAuthUserId,
      degraded: true,
      degradedReason: error instanceof OfflineDatabaseError ? error.reason : 'open_failed',
      close: () => Promise.resolve(),
    };
  }
}

function createSqliteStore(database: SqlConnection): LocalStore {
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

    putRecord: async (record) => {
      await database.runAsync(
        `insert into records (key, payload) values (?, ?)
         on conflict (key) do update set payload = excluded.payload`,
        [record.key, JSON.stringify(record)],
      );
    },

    getRecord: async (key) => {
      const row = await database.getFirstAsync<PayloadRow>(
        `select payload from records where key = ?`,
        [key],
      );
      return row === null ? null : parse<CachedRecord>(row);
    },

    removeRecord: async (key) => {
      await database.runAsync(`delete from records where key = ?`, [key]);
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

    clearCachedData: async () => {
      // §2: the cache leaves with the person; §7: their unsent work does not.
      await database.runAsync(`delete from days`);
      await database.runAsync(`delete from records`);
      const rows = await database.getAllAsync<PayloadRow & { id: string }>(
        `select id, payload from conflicts`,
      );
      for (const row of rows) {
        if (parse<ConflictRecord>(row).acknowledged) {
          await database.runAsync(`delete from conflicts where id = ?`, [row.id]);
        }
      }
    },

    clearAll: async () => {
      // Everything, unsent work included: an explicit discard, or work the
      // office queue already holds. The same table list the owner check
      // wipes, in one transaction.
      await wipeOfflineData(database);
    },
  };
}
