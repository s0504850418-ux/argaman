import { describe, expect, it, vi } from 'vitest';

import {
  DATABASE_KEY_BYTES,
  OFFLINE_DATA_TABLES,
  OFFLINE_SCHEMA,
  OfflineDatabaseError,
  SQL,
  createOwnerRegistry,
  keyPragma,
  offlineDatabaseName,
  obtainDatabaseKey,
  openEncryptedDatabase,
  storeVisibleTo,
  wipeOfflineData,
} from './offline-database.ts';
import type {
  DatabaseDriver,
  KeyVault,
  RandomBytes,
  SqlConnection,
  SqlValue,
} from './offline-database.ts';

/**
 * QA findings D3 and D4, against a model of SQLCipher.
 *
 * There is no SQLite engine in Node 20, let alone SQLCipher, so the database
 * here is a model — but a model of the rules that matter, enforced rather than
 * assumed:
 *
 *   * a file keyed with one key cannot be read with another, or with none: the
 *     read fails, as SQLCipher's "file is not a database" does;
 *   * plain SQLite answers nothing to `PRAGMA cipher_version` and silently
 *     accepts `PRAGMA key`, which is exactly the trap D3 fell into;
 *   * a transaction that does not commit leaves nothing behind.
 *
 * Every statement the module issues is recognised by exact text, and an
 * unrecognised one throws, so a new statement cannot slip past the model.
 *
 * **What this does not prove, and a real device must:** that expo-sqlite's
 * SQLCipher build really encrypts the file on disk, that a copied file is
 * unreadable without the key, and that the keystore holds the key across a
 * force-quit, a reboot and an OS upgrade.
 */

// ---------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------

interface ModelFile {
  /** The key the file was encrypted with; null for a file with no key. */
  key: string | null;
  tables: Map<string, SqlValue[][]> | null;
  owner: string | null;
}

class NotADatabase extends Error {
  constructor() {
    super('file is not a database');
  }
}

class SimulatedCrash extends Error {}

const KEY_STATEMENT = /^PRAGMA key = "x'([0-9a-f]{64})'"$/;

class ModelSqlCipher implements DatabaseDriver {
  /** False models a build without SQLCipher: plain SQLite. */
  cipherLinked = true;
  readonly files = new Map<string, ModelFile>();
  /** One entry per connection: every statement, in order. */
  readonly connections: string[][] = [];
  crashOnBindOwner = false;
  openFails = false;

  open(name: string): Promise<SqlConnection> {
    if (this.openFails) return Promise.reject(new Error('cannot open'));
    if (!this.files.has(name)) this.files.set(name, { key: null, tables: null, owner: null });
    const file = this.files.get(name)!;
    const log: string[] = [];
    this.connections.push(log);

    let appliedKey: string | null = null;
    let snapshot: { tables: Map<string, SqlValue[][]> | null; owner: string | null } | null = null;

    const readable = () => {
      if (!this.cipherLinked) return; // plain SQLite reads anything
      if (file.key !== null && file.key !== appliedKey) throw new NotADatabase();
      if (file.key === null && file.tables !== null && appliedKey !== null) {
        // A plaintext file opened with a key: SQLCipher cannot read it.
        throw new NotADatabase();
      }
    };

    const connection: SqlConnection = {
      execAsync: (sql) => {
        log.push(sql);
        const keyMatch = KEY_STATEMENT.exec(sql);
        if (keyMatch !== null) {
          if (this.cipherLinked) appliedKey = keyMatch[1]!;
          return Promise.resolve();
        }
        try {
          if (sql === OFFLINE_SCHEMA) {
            readable();
            if (file.tables === null) {
              // The first write fixes the encryption: keyed on a SQLCipher
              // build, plaintext on plain SQLite.
              file.key = this.cipherLinked ? appliedKey : null;
              file.tables = new Map(OFFLINE_DATA_TABLES.map((table) => [table, []]));
            }
            return Promise.resolve();
          }
          if (sql === SQL.begin) {
            readable();
            snapshot = { tables: cloneTables(file.tables), owner: file.owner };
            return Promise.resolve();
          }
          if (sql === SQL.commit) {
            snapshot = null;
            return Promise.resolve();
          }
          if (sql === SQL.rollback) {
            if (snapshot !== null) {
              file.tables = snapshot.tables;
              file.owner = snapshot.owner;
              snapshot = null;
            }
            return Promise.resolve();
          }
        } catch (error: unknown) {
          return Promise.reject(error instanceof Error ? error : new Error(String(error)));
        }
        return Promise.reject(new Error(`the model does not know: ${sql}`));
      },

      getFirstAsync: <T>(sql: string) => {
        log.push(sql);
        try {
          if (sql === SQL.cipherVersion) {
            return Promise.resolve(
              (this.cipherLinked ? { cipher_version: '4.6.1 community' } : null) as T | null,
            );
          }
          if (sql === SQL.keyCheck) {
            readable();
            return Promise.resolve({ count: file.tables?.size ?? 0 } as T);
          }
          if (sql === SQL.countUnsent) {
            readable();
            const count = ['outbound', 'photos', 'conflicts'].reduce(
              (sum, table) => sum + (file.tables?.get(table)?.length ?? 0),
              0,
            );
            return Promise.resolve({ count } as T);
          }
          if (sql === SQL.readOwner) {
            readable();
            return Promise.resolve(
              (file.owner === null ? null : { auth_user_id: file.owner }) as T | null,
            );
          }
        } catch (error: unknown) {
          return Promise.reject(error instanceof Error ? error : new Error(String(error)));
        }
        return Promise.reject(new Error(`the model does not know: ${sql}`));
      },

      getAllAsync: (sql) => {
        log.push(sql);
        return Promise.reject(new Error(`the model does not know: ${sql}`));
      },

      runAsync: (sql, params) => {
        log.push(sql);
        try {
          readable();
          if (sql === SQL.clearOwner) {
            file.owner = null;
            return Promise.resolve();
          }
          if (sql === SQL.bindOwner) {
            if (this.crashOnBindOwner) throw new SimulatedCrash('the process died here');
            file.owner = String(params?.[0]);
            return Promise.resolve();
          }
          const table = OFFLINE_DATA_TABLES.find((name) => sql === SQL.clearTable(name));
          if (table !== undefined) {
            file.tables?.set(table, []);
            return Promise.resolve();
          }
        } catch (error: unknown) {
          return Promise.reject(error instanceof Error ? error : new Error(String(error)));
        }
        return Promise.reject(new Error(`the model does not know: ${sql}`));
      },

      closeAsync: () => Promise.resolve(),
    };

    return Promise.resolve(connection);
  }

  remove(name: string): Promise<void> {
    this.files.delete(name);
    return Promise.resolve();
  }

  /** Puts a person's work in the file, as a day of use would. */
  seed(name: string, rows: number): void {
    const file = this.files.get(name)!;
    for (const table of OFFLINE_DATA_TABLES) {
      file.tables!.set(
        table,
        Array.from({ length: rows }, (_, index) => [`${table}-${String(index)}`]),
      );
    }
  }

  /** Puts rows in one table only: a cache with nothing unsent, say. */
  seedTable(name: string, table: (typeof OFFLINE_DATA_TABLES)[number], rows: number): void {
    this.files.get(name)!.tables!.set(
      table,
      Array.from({ length: rows }, (_, index) => [`${table}-${String(index)}`]),
    );
  }

  rowCount(name: string): number {
    const file = this.files.get(name);
    if (file?.tables === null || file === undefined) return 0;
    return [...file.tables.values()].reduce((sum, rows) => sum + rows.length, 0);
  }
}

function cloneTables(tables: Map<string, SqlValue[][]> | null) {
  return tables === null ? null : new Map([...tables].map(([name, rows]) => [name, [...rows]]));
}

class ModelKeystore implements KeyVault {
  value: string | null = null;
  unavailable = false;
  /** Models a write that reports success and keeps nothing. */
  dropsWrites = false;
  writes = 0;

  read(): Promise<string | null> {
    if (this.unavailable) return Promise.reject(new Error('keystore unavailable'));
    return Promise.resolve(this.value);
  }

  write(key: string): Promise<void> {
    if (this.unavailable) return Promise.reject(new Error('keystore unavailable'));
    this.writes += 1;
    if (!this.dropsWrites) this.value = key;
    return Promise.resolve();
  }
}

const NAME = 'argaman-offline.db';
const USER_A = 'auth-user-a';
const USER_B = 'auth-user-b';

let counter = 0;
const randomBytes: RandomBytes = (count) => {
  counter += 1;
  return Promise.resolve(
    Uint8Array.from({ length: count }, (_, index) => (index * 7 + counter) % 256),
  );
};

function world() {
  return { driver: new ModelSqlCipher(), vault: new ModelKeystore() };
}

function open(
  env: { driver: ModelSqlCipher; vault: ModelKeystore },
  owner: string,
  random: RandomBytes = randomBytes,
) {
  return openEncryptedDatabase({
    driver: env.driver,
    vault: env.vault,
    randomBytes: random,
    name: NAME,
    ownerAuthUserId: owner,
  });
}

// ---------------------------------------------------------------------------
// D3 — the key
// ---------------------------------------------------------------------------

describe('the database key', () => {
  it('is made once, from 32 random bytes, and kept only in the keystore', async () => {
    const env = world();
    const random = vi.fn(randomBytes);

    await open(env, USER_A, random);
    await open(env, USER_A, random);
    await open(env, USER_A, random);

    expect(random).toHaveBeenCalledTimes(1);
    expect(random).toHaveBeenCalledWith(DATABASE_KEY_BYTES);
    expect(env.vault.writes).toBe(1);
    expect(env.vault.value).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is read back from the keystore on every later call, never regenerated', async () => {
    const vault = new ModelKeystore();
    const random = vi.fn(randomBytes);

    const first = await obtainDatabaseKey(vault, random);
    const second = await obtainDatabaseKey(vault, random);

    expect(second).toBe(first);
    expect(random).toHaveBeenCalledTimes(1);
    expect(vault.value).toBe(first);
  });

  it('is applied before anything else touches the file, on every connection', async () => {
    const env = world();
    await open(env, USER_A);
    await open(env, USER_A);

    for (const statements of env.driver.connections) {
      expect(statements[0]).toBe(keyPragma(env.vault.value!));
      // The schema and every read come after it.
      expect(statements.indexOf(OFFLINE_SCHEMA)).toBeGreaterThan(0);
    }
  });

  it('appears in exactly one statement, and in no table, row or owner record', async () => {
    const env = world();
    await open(env, USER_A);
    const key = env.vault.value!;

    const mentions = env.driver.connections.flat().filter((sql) => sql.includes(key));
    expect(mentions).toEqual([keyPragma(key)]);

    const file = env.driver.files.get(NAME)!;
    const stored = JSON.stringify({ tables: [...(file.tables ?? new Map())], owner: file.owner });
    expect(stored).not.toContain(key);
  });

  it('encrypts the file: another key, or none, cannot read it', async () => {
    const env = world();
    const opened = await open(env, USER_A);
    await opened.connection.closeAsync();

    const intruder = await env.driver.open(NAME);
    await expect(intruder.getFirstAsync(SQL.keyCheck)).rejects.toThrow('file is not a database');

    const wrongKey = await env.driver.open(NAME);
    await wrongKey.execAsync(keyPragma('0'.repeat(64)));
    await expect(wrongKey.getFirstAsync(SQL.readOwner)).rejects.toThrow('file is not a database');
  });

  it('accepts only 64 lowercase hex digits in the key statement', () => {
    expect(() => keyPragma(`${'a'.repeat(63)}'`)).toThrow(OfflineDatabaseError);
    expect(() => keyPragma(`x'; DROP TABLE days; --`)).toThrow(OfflineDatabaseError);
    expect(() => keyPragma('A'.repeat(64))).toThrow(OfflineDatabaseError);
  });
});

describe('failing safe', () => {
  it('opens nothing when the keystore cannot be read', async () => {
    const env = world();
    env.vault.unavailable = true;

    await expect(open(env, USER_A)).rejects.toMatchObject({ reason: 'key_unavailable' });
    expect(env.driver.connections).toEqual([]);
    expect(env.driver.files.size).toBe(0);
  });

  it('opens nothing when the keystore reports a write it did not keep', async () => {
    // Otherwise the database would be encrypted with a key gone at next launch.
    const env = world();
    env.vault.dropsWrites = true;

    await expect(open(env, USER_A)).rejects.toMatchObject({ reason: 'key_unavailable' });
    expect(env.driver.connections).toEqual([]);
  });

  it('opens nothing when the random source is short', async () => {
    const env = world();
    await expect(
      open(env, USER_A, (count) => Promise.resolve(new Uint8Array(count - 1))),
    ).rejects.toMatchObject({ reason: 'key_unavailable' });
    expect(env.vault.value).toBeNull();
  });

  it('never uses a malformed key found in the keystore', async () => {
    const env = world();
    env.vault.value = 'not-a-key';

    await expect(open(env, USER_A)).rejects.toMatchObject({ reason: 'key_unavailable' });
    expect(env.driver.connections).toEqual([]);
  });

  it('refuses a build without SQLCipher, and writes nothing to the file', async () => {
    // Plain SQLite accepts `PRAGMA key` and ignores it. Trusting it would write
    // a customer's addresses to disk in the clear.
    const env = world();
    env.driver.cipherLinked = false;

    await expect(open(env, USER_A)).rejects.toMatchObject({ reason: 'cipher_missing' });
    const statements = env.driver.connections.flat();
    expect(statements).not.toContain(OFFLINE_SCHEMA);
    expect(env.driver.files.get(NAME)?.tables ?? null).toBeNull();
  });

  it('reports a driver that will not open at all', async () => {
    const env = world();
    env.driver.openFails = true;
    await expect(open(env, USER_A)).rejects.toMatchObject({ reason: 'open_failed' });
  });

  it('replaces a file no key on this device can read, rather than stay degraded forever', async () => {
    const env = world();
    await open(env, USER_A);
    env.driver.seed(NAME, 3);

    // The keystore was reset: the next key cannot read the old file.
    env.vault.value = null;

    const reopened = await open(env, USER_A);
    expect(reopened.recreated).toBe(true);
    expect(env.driver.rowCount(NAME)).toBe(0);
    expect(env.driver.files.get(NAME)!.key).toBe(env.vault.value);
  });
});

// ---------------------------------------------------------------------------
// D4 — whose data it is
// ---------------------------------------------------------------------------

describe('the owner of the cache', () => {
  it('is bound on first open', async () => {
    const env = world();
    const opened = await open(env, USER_A);

    expect(opened.reset).toBe('bound');
    expect(env.driver.files.get(NAME)!.owner).toBe(USER_A);
  });

  it('keeps the same person’s work across a relaunch', async () => {
    const env = world();
    await open(env, USER_A);
    env.driver.seed(NAME, 4);

    const again = await open(env, USER_A);
    expect(again.reset).toBe('none');
    expect(env.driver.rowCount(NAME)).toBe(4 * OFFLINE_DATA_TABLES.length);
  });

  it('never shows user A’s cache to user B on the same phone', async () => {
    const env = world();
    await open(env, USER_A);
    env.driver.seedTable(NAME, 'days', 5);

    // A signs out, and the wipe never runs: the app was killed first.
    const asB = await open(env, USER_B);

    expect(asB.reset).toBe('owner_changed');
    expect(asB.ownerAuthUserId).toBe(USER_B);
    expect(env.driver.rowCount(NAME)).toBe(0);
    expect(env.driver.files.get(NAME)!.owner).toBe(USER_B);
  });

  it('refuses B a file that still holds A’s unsent work, and deletes none of it (M5)', async () => {
    for (const table of ['outbound', 'photos', 'conflicts'] as const) {
      const env = world();
      await open(env, USER_A);
      env.driver.seedTable(NAME, 'days', 2);
      env.driver.seedTable(NAME, table, 1);

      await expect(open(env, USER_B), table).rejects.toMatchObject({ reason: 'owner_mismatch' });
      expect(env.driver.files.get(NAME)!.owner, table).toBe(USER_A);
      expect(env.driver.rowCount(NAME), table).toBe(3);

      // A still opens it as they left it.
      const asA = await open(env, USER_A);
      expect(asA.reset, table).toBe('none');
    }
  });

  it('wipes before binding, inside one transaction', async () => {
    const env = world();
    await open(env, USER_A);
    env.driver.seedTable(NAME, 'days', 1);
    await open(env, USER_B);

    const statements = env.driver.connections.at(-1)!;
    const begin = statements.indexOf(SQL.begin);
    const bind = statements.indexOf(SQL.bindOwner);
    const commit = statements.indexOf(SQL.commit);
    expect(begin).toBeGreaterThan(statements.indexOf(SQL.readOwner));
    for (const table of OFFLINE_DATA_TABLES) {
      const clear = statements.indexOf(SQL.clearTable(table));
      expect(clear).toBeGreaterThan(begin);
      expect(clear).toBeLessThan(bind);
    }
    expect(commit).toBeGreaterThan(bind);
  });

  it('survives a crash in the middle of the hand-over without exposing anything', async () => {
    const env = world();
    await open(env, USER_A);
    env.driver.seedTable(NAME, 'days', 2);

    env.driver.crashOnBindOwner = true;
    await expect(open(env, USER_B)).rejects.toBeInstanceOf(OfflineDatabaseError);
    // The transaction did not commit: A still owns A's rows, and B was given
    // no store to read them through.
    expect(env.driver.files.get(NAME)!.owner).toBe(USER_A);

    env.driver.crashOnBindOwner = false;
    const asB = await open(env, USER_B);
    expect(asB.reset).toBe('owner_changed');
    expect(env.driver.rowCount(NAME)).toBe(0);
  });

  it('treats a database with data and no recorded owner as nobody’s', async () => {
    // A cache from before ownership was recorded cannot be shown to be this
    // person's, so it is not shown to anyone.
    const env = world();
    await open(env, USER_A);
    env.driver.seed(NAME, 2);
    env.driver.files.get(NAME)!.owner = null;

    const opened = await open(env, USER_A);
    expect(opened.reset).toBe('bound');
    expect(env.driver.rowCount(NAME)).toBe(0);
  });

  it('still wipes on sign-out, and keeps the owner record', async () => {
    const env = world();
    const opened = await open(env, USER_A);
    env.driver.seed(NAME, 3);

    await wipeOfflineData(opened.connection);

    expect(env.driver.rowCount(NAME)).toBe(0);
    expect(env.driver.files.get(NAME)!.owner).toBe(USER_A);
  });
});

describe('which store a screen may be given', () => {
  const store = { name: 'the store' };

  it('only the one opened for the person now signed in, and only for a field role', () => {
    expect(
      storeVisibleTo({
        enabled: true,
        authUserId: USER_A,
        opened: { ownerAuthUserId: USER_A, store },
      }),
    ).toBe(store);
  });

  it('nothing while the handle still belongs to the previous person', () => {
    // B's identity arrived before A's wipe and close finished.
    expect(
      storeVisibleTo({
        enabled: true,
        authUserId: USER_B,
        opened: { ownerAuthUserId: USER_A, store },
      }),
    ).toBeNull();
  });

  it('nothing for a role that is not a field role, or with nobody signed in', () => {
    const opened = { ownerAuthUserId: USER_A, store };
    expect(storeVisibleTo({ enabled: false, authUserId: USER_A, opened })).toBeNull();
    expect(storeVisibleTo({ enabled: true, authUserId: null, opened })).toBeNull();
    expect(storeVisibleTo({ enabled: true, authUserId: USER_A, opened: null })).toBeNull();
  });
});

describe('one database per person, and a list of whose are on the phone (M5)', () => {
  it('names each person’s file after their auth user, and nothing else', () => {
    expect(offlineDatabaseName('0B3F0E1C-1111-4222-8333-444455556666')).toBe(
      'argaman-offline-0b3f0e1c-1111-4222-8333-444455556666.db',
    );
    for (const bad of ['', '../escape', 'auth-user-a', "x'; drop table outbound; --"]) {
      expect(() => offlineDatabaseName(bad), bad).toThrow(OfflineDatabaseError);
    }
  });

  it('remembers and forgets owners without losing one to a failed read', async () => {
    let stored: string | null = null;
    let failRead = false;
    const registry = createOwnerRegistry({
      read: () => (failRead ? Promise.reject(new Error('keystore busy')) : Promise.resolve(stored)),
      write: (value) => {
        stored = value;
        return Promise.resolve();
      },
    });

    await registry.remember(USER_A);
    await registry.remember(USER_B);
    await registry.remember(USER_A);
    expect(await registry.list()).toEqual([USER_A, USER_B]);

    // A keystore that will not answer lists nothing, and writes nothing over the entry.
    failRead = true;
    expect(await registry.list()).toEqual([]);
    await expect(registry.remember('someone-else')).rejects.toThrow('keystore busy');
    failRead = false;
    expect(await registry.list()).toEqual([USER_A, USER_B]);

    await registry.forget(USER_A);
    expect(await registry.list()).toEqual([USER_B]);
  });
});
