/**
 * The encrypted offline database: its key, and whose data it holds.
 *
 * Two QA findings meet here.
 *
 * **D3 — SQLCipher was linked and never keyed.** `useSQLCipher` in app.json
 * compiles SQLCipher into the binary. It does not encrypt anything: SQLCipher
 * encrypts a database only once `PRAGMA key` has been issued on the connection,
 * and nothing ever issued it. Every technician's cache — customers' addresses,
 * job notes, a day's work — was a plain SQLite file. The comment that said the
 * key was "managed by the platform keystore" described something that did not
 * exist.
 *
 * So the key is made and applied here:
 *
 *   * **Made once**, from 32 bytes of the platform's cryptographic random
 *     source, and kept **only** in the secure keystore (iOS Keychain, Android
 *     Keystore-backed storage) under its own name. Never in AsyncStorage, never
 *     in the database, never in a log, an environment file or this repository.
 *   * **Applied first.** `PRAGMA key` is the first statement on every
 *     connection, before the schema is created and before a row is read.
 *   * **Proven, not assumed.** SQLCipher answers `PRAGMA cipher_version`; plain
 *     SQLite answers nothing, and in plain SQLite `PRAGMA key` is silently
 *     ignored. A build without SQLCipher is therefore refused rather than
 *     trusted, and a wrong key is caught by reading the schema before anything
 *     is written.
 *   * **Failing safe.** No key, no keystore, no SQLCipher: the database is not
 *     opened and the caller falls back to memory, which the interface already
 *     reports as degraded. Nothing is ever written to a file unencrypted.
 *
 * **D4 — the cache was not bound to a person.** Signing out wipes the tables,
 * but the wipe is asynchronous and can be interrupted, and a second technician
 * signing in on the same phone opened the same file. The database now records
 * the auth user it belongs to, and every open compares:
 *
 *   * first open — nothing recorded — binds the database to this user;
 *   * the same user — opens as it is;
 *   * a different user, or a database whose owner is unknown — **wiped before
 *     the store is handed out**, and bound to the new user, in one transaction;
 *   * a different user while the recorded owner still has unsent work —
 *     **refused, and nothing is wiped** (QA finding M5). Each person's work
 *     lives in their own file (`offlineDatabaseName`), so this is a guard
 *     rather than a path the app takes; the other person's work is handed to
 *     the office queue, never deleted to make room.
 *
 * A crash anywhere in that sequence leaves either the old owner with the old
 * data or the new owner with none, because the wipe and the new owner commit
 * together. The next open compares again. There is no interleaving in which B
 * reads A's rows.
 *
 * Nothing here imports a native module. The app supplies the driver (expo-
 * sqlite), the keystore (expo-secure-store) and the random source (expo-
 * crypto); the tests supply models of all three.
 *
 * **What only a device can prove:** that expo-sqlite's SQLCipher build encrypts
 * the file on disk, that the keystore survives a force-quit and an OS upgrade,
 * and that a copied database file is unreadable without the key.
 */

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

export type SqlValue = string | number | null;

/** The slice of an expo-sqlite connection this module uses. */
export interface SqlConnection {
  execAsync: (sql: string) => Promise<void>;
  getFirstAsync: <T>(sql: string, params?: readonly SqlValue[]) => Promise<T | null>;
  getAllAsync: <T>(sql: string, params?: readonly SqlValue[]) => Promise<T[]>;
  runAsync: (sql: string, params?: readonly SqlValue[]) => Promise<void>;
  closeAsync: () => Promise<void>;
}

export interface DatabaseDriver {
  open: (name: string) => Promise<SqlConnection>;
  /** Deletes the database file. Only ever called with the connection closed. */
  remove: (name: string) => Promise<void>;
}

/** Where the database key lives. Throws when the keystore is unavailable. */
export interface KeyVault {
  read: () => Promise<string | null>;
  write: (key: string) => Promise<void>;
}

export type RandomBytes = (count: number) => Promise<Uint8Array>;

// ---------------------------------------------------------------------------
// The schema, and every statement this module issues
// ---------------------------------------------------------------------------

/** The keystore entry the database key is kept under. Nothing else writes to it. */
export const DATABASE_KEY_VAULT_NAME = 'argaman.offline-database-key';

export const DATABASE_KEY_BYTES = 32;

/** The tables holding a person's work. Wiped together, always. */
export const OFFLINE_DATA_TABLES = [
  'outbound',
  'photos',
  'days',
  // The details behind the days (round 2a item 0, 2026-09-29): a visit, a
  // ticket, a visit's checklists — the cache's, wiped with it.
  'records',
  'conflicts',
  'counters',
] as const;

export const OFFLINE_SCHEMA = `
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

  create table if not exists records (
    key text primary key,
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

  create table if not exists local_owner (
    id integer primary key check (id = 1),
    auth_user_id text not null
  );
`;

export const SQL = {
  cipherVersion: 'PRAGMA cipher_version',
  /** Reads the schema: the first statement that needs the key to be right. */
  keyCheck: 'SELECT count(*) AS count FROM sqlite_master',
  readOwner: 'SELECT auth_user_id FROM local_owner WHERE id = 1',
  begin: 'BEGIN IMMEDIATE',
  commit: 'COMMIT',
  rollback: 'ROLLBACK',
  clearOwner: 'DELETE FROM local_owner',
  bindOwner: 'INSERT INTO local_owner (id, auth_user_id) VALUES (1, ?)',
  clearTable: (table: (typeof OFFLINE_DATA_TABLES)[number]) => `DELETE FROM ${table}`,
  /** Work that has not left the device: the queue, the photos, the unresolved conflicts. */
  countUnsent:
    'SELECT (SELECT count(*) FROM outbound) + (SELECT count(*) FROM photos) + (SELECT count(*) FROM conflicts) AS count',
} as const;

const HEX_KEY = /^[0-9a-f]{64}$/;

/**
 * The key statement.
 *
 * A raw 256-bit key in SQLCipher's `x'…'` form, which skips the passphrase
 * derivation a random key does not need. The value is validated as exactly
 * sixty-four lowercase hex digits before it is placed in the statement, so
 * nothing else can ever be.
 */
export function keyPragma(hexKey: string): string {
  if (!HEX_KEY.test(hexKey)) throw new OfflineDatabaseError('key_unavailable');
  return `PRAGMA key = "x'${hexKey}'"`;
}

// ---------------------------------------------------------------------------
// The key
// ---------------------------------------------------------------------------

export type OfflineDatabaseFailure =
  | 'key_unavailable'
  | 'cipher_missing'
  | 'open_failed'
  /** The file belongs to somebody else who still has unsent work in it. */
  | 'owner_mismatch';

export class OfflineDatabaseError extends Error {
  constructor(readonly reason: OfflineDatabaseFailure) {
    super(`offline database unavailable: ${reason}`);
    this.name = 'OfflineDatabaseError';
  }
}

function toHex(bytes: Uint8Array): string {
  let hex = '';
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

/**
 * The database key: read from the keystore, or made once and kept there.
 *
 * A new key is read back after it is written, and used only if the keystore
 * returns exactly what was stored. A write that silently did not persist would
 * otherwise encrypt the database with a key that is gone at the next launch.
 */
export async function obtainDatabaseKey(
  vault: KeyVault,
  randomBytes: RandomBytes,
): Promise<string> {
  let existing: string | null;
  try {
    existing = await vault.read();
  } catch {
    throw new OfflineDatabaseError('key_unavailable');
  }

  if (existing !== null) {
    if (!HEX_KEY.test(existing)) throw new OfflineDatabaseError('key_unavailable');
    return existing;
  }

  let created: string;
  try {
    const bytes = await randomBytes(DATABASE_KEY_BYTES);
    if (bytes.length !== DATABASE_KEY_BYTES) throw new OfflineDatabaseError('key_unavailable');
    created = toHex(bytes);
    await vault.write(created);
    const stored = await vault.read();
    if (stored !== created) throw new OfflineDatabaseError('key_unavailable');
  } catch {
    throw new OfflineDatabaseError('key_unavailable');
  }
  return created;
}

// ---------------------------------------------------------------------------
// Opening
// ---------------------------------------------------------------------------

export type OwnerReset = 'none' | 'bound' | 'owner_changed';

export interface OpenedDatabase {
  connection: SqlConnection;
  ownerAuthUserId: string;
  /** What happened to the data on the way in. */
  reset: OwnerReset;
  /** True when an undecryptable file was deleted and a fresh one created. */
  recreated: boolean;
}

export interface OpenInput {
  driver: DatabaseDriver;
  vault: KeyVault;
  randomBytes: RandomBytes;
  name: string;
  ownerAuthUserId: string;
}

/**
 * Opens the database keyed, checked and bound to its owner, or throws an
 * `OfflineDatabaseError` naming why it cannot be had.
 */
export async function openEncryptedDatabase(input: OpenInput): Promise<OpenedDatabase> {
  const key = await obtainDatabaseKey(input.vault, input.randomBytes);

  let recreated = false;
  let connection: SqlConnection;
  try {
    connection = await keyedConnection(input, key);
  } catch (error: unknown) {
    if (!(error instanceof UnreadableDatabase)) throw error;
    /*
     * The file will not decrypt with the key this device holds: a keystore
     * reset, a restore from backup, or a file from a build that never keyed it.
     * No key the device has can read it, so nothing in it is recoverable here;
     * the file is replaced rather than left to make every launch degraded.
     */
    await input.driver.remove(input.name).catch(() => undefined);
    recreated = true;
    try {
      connection = await keyedConnection(input, key);
    } catch (second: unknown) {
      throw second instanceof OfflineDatabaseError
        ? second
        : new OfflineDatabaseError('open_failed');
    }
  }

  try {
    await connection.execAsync(OFFLINE_SCHEMA);
    const reset = await bindToOwner(connection, input.ownerAuthUserId);
    return { connection, ownerAuthUserId: input.ownerAuthUserId, reset, recreated };
  } catch (error: unknown) {
    await connection.closeAsync().catch(() => undefined);
    throw error instanceof OfflineDatabaseError ? error : new OfflineDatabaseError('open_failed');
  }
}

class UnreadableDatabase extends Error {}

async function keyedConnection(input: OpenInput, key: string): Promise<SqlConnection> {
  let connection: SqlConnection;
  try {
    connection = await input.driver.open(input.name);
  } catch {
    throw new OfflineDatabaseError('open_failed');
  }

  try {
    // First, before anything else touches the file.
    await connection.execAsync(keyPragma(key));

    // Plain SQLite ignores the key without complaint. Refuse to go on.
    const cipher = await connection.getFirstAsync<{ cipher_version?: unknown }>(SQL.cipherVersion);
    if (
      cipher === null ||
      typeof cipher.cipher_version !== 'string' ||
      cipher.cipher_version === ''
    ) {
      throw new OfflineDatabaseError('cipher_missing');
    }
  } catch (error: unknown) {
    await connection.closeAsync().catch(() => undefined);
    throw error instanceof OfflineDatabaseError ? error : new OfflineDatabaseError('open_failed');
  }

  try {
    await connection.getFirstAsync(SQL.keyCheck);
  } catch {
    await connection.closeAsync().catch(() => undefined);
    throw new UnreadableDatabase();
  }

  return connection;
}

/**
 * Binds the database to its owner, wiping it first when the owner is anyone
 * else — including nobody recorded, since a database whose owner is unknown
 * cannot be shown to be this person's.
 */
async function bindToOwner(
  connection: SqlConnection,
  ownerAuthUserId: string,
): Promise<OwnerReset> {
  const row = await connection.getFirstAsync<{ auth_user_id: string }>(SQL.readOwner);
  if (row !== null && row.auth_user_id === ownerAuthUserId) return 'none';

  if (row !== null) {
    // Another person's file. Their cache may go; their unsent work may not.
    const unsent = await connection.getFirstAsync<{ count: number }>(SQL.countUnsent);
    if ((unsent?.count ?? 0) > 0) throw new OfflineDatabaseError('owner_mismatch');
  }

  await connection.execAsync(SQL.begin);
  try {
    for (const table of OFFLINE_DATA_TABLES) await connection.runAsync(SQL.clearTable(table));
    await connection.runAsync(SQL.clearOwner);
    await connection.runAsync(SQL.bindOwner, [ownerAuthUserId]);
    await connection.execAsync(SQL.commit);
  } catch (error: unknown) {
    await connection.execAsync(SQL.rollback).catch(() => undefined);
    throw error;
  }
  return row === null ? 'bound' : 'owner_changed';
}

/**
 * The database file for one person.
 *
 * One file each, so a second technician signing in on a phone opens their own
 * and never needs the first one's emptied (QA finding M5). The auth user id is
 * a uuid; anything else is refused rather than put into a file name.
 */
export function offlineDatabaseName(ownerAuthUserId: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ownerAuthUserId)) {
    throw new OfflineDatabaseError('open_failed');
  }
  return `argaman-offline-${ownerAuthUserId.toLowerCase()}.db`;
}

/** The keystore entry listing whose databases are on this phone. Ids only, never contents. */
export const OFFLINE_OWNERS_VAULT_NAME = 'argaman.offline.owners';

export interface OwnerRegistryStorage {
  read: () => Promise<string | null>;
  write: (value: string) => Promise<void>;
}

export interface OwnerRegistry {
  list: () => Promise<string[]>;
  remember: (ownerAuthUserId: string) => Promise<void>;
  forget: (ownerAuthUserId: string) => Promise<void>;
}

/**
 * Whose sealed work is on this phone.
 *
 * Read defensively: an entry that cannot be parsed is treated as an empty list
 * for reading, but is never overwritten by a failed read, so a keystore hiccup
 * cannot make the app forget a person's file exists.
 */
export function createOwnerRegistry(storage: OwnerRegistryStorage): OwnerRegistry {
  const read = async (): Promise<string[]> => {
    const raw = await storage.read();
    if (raw === null || raw === '') return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  };

  return {
    list: async () => {
      try {
        return await read();
      } catch {
        return [];
      }
    },
    remember: async (owner) => {
      const owners = await read();
      if (!owners.includes(owner)) await storage.write(JSON.stringify([...owners, owner]));
    },
    forget: async (owner) => {
      const owners = await read();
      if (owners.includes(owner)) {
        await storage.write(JSON.stringify(owners.filter((id) => id !== owner)));
      }
    },
  };
}

/** Wipes a person's work, leaving the owner record as it is. One transaction. */
export async function wipeOfflineData(connection: SqlConnection): Promise<void> {
  await connection.execAsync(SQL.begin);
  try {
    for (const table of OFFLINE_DATA_TABLES) await connection.runAsync(SQL.clearTable(table));
    await connection.execAsync(SQL.commit);
  } catch (error: unknown) {
    await connection.execAsync(SQL.rollback).catch(() => undefined);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Which store a screen may be given
// ---------------------------------------------------------------------------

/**
 * The store for the current identity, or nothing.
 *
 * The provider opens the store for one auth user. Opening, closing and wiping
 * are asynchronous, so there are moments when the handle it holds belongs to a
 * previous person while the session already belongs to the next. In those
 * moments the answer is null: a store is handed out only while it is open for
 * exactly the auth user now signed in, and only for a field role.
 */
export function storeVisibleTo<T>(input: {
  enabled: boolean;
  authUserId: string | null;
  opened: { ownerAuthUserId: string; store: T } | null;
}): T | null {
  const { enabled, authUserId, opened } = input;
  if (!enabled || authUserId === null || opened === null) return null;
  return opened.ownerAuthUserId === authUserId ? opened.store : null;
}
