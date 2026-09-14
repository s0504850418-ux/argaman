import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * What the device adapter for the offline database may and may not do.
 *
 * `offline-database.ts` in `@argaman/mobile-core` holds the key lifecycle and
 * the owner binding, and is tested against a model of SQLCipher. The adapter
 * that wires it to expo-sqlite, expo-secure-store and expo-crypto cannot run in
 * Node, so the promises it has to keep are held here, on its source, where a
 * regression would otherwise go unnoticed until a phone was lost:
 *
 *   * no database is opened except through the keyed path (QA finding D3);
 *   * the key goes to the platform keystore and nowhere else — not
 *     AsyncStorage, not a log line;
 *   * the keystore entry is kept off iCloud Keychain and unreadable while the
 *     device is locked.
 */

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ADAPTER = readFileSync(join(ROOT, 'apps/mobile-app/src/lib/sqlite-store.ts'), 'utf8');
const MODULE = readFileSync(join(ROOT, 'packages/mobile-core/src/offline-database.ts'), 'utf8');

function occurrences(source: string, needle: string): number {
  return source.split(needle).length - 1;
}

describe('the offline database adapter', () => {
  it('opens a database only inside the driver it hands to the keyed open', () => {
    expect(occurrences(ADAPTER, 'openDatabaseAsync(')).toBe(1);
    expect(ADAPTER).toMatch(
      /const driver: DatabaseDriver = \{\s*open: async \(name\) => \{\s*const database = await SQLite\.openDatabaseAsync\(name\);/,
    );
    expect(ADAPTER).toContain('openEncryptedDatabase({');
    // The schema is the module's; the adapter never creates tables unkeyed.
    expect(ADAPTER).not.toMatch(/create table/i);
  });

  it('keeps the key in the platform keystore, locked and device-only', () => {
    expect(ADAPTER).toContain('SecureStore.getItemAsync(DATABASE_KEY_VAULT_NAME');
    expect(ADAPTER).toContain('SecureStore.setItemAsync(DATABASE_KEY_VAULT_NAME');
    expect(ADAPTER).toContain('WHEN_UNLOCKED_THIS_DEVICE_ONLY');
    // Not the session store's wrapper, whose memory fallback would hand out a
    // key that is gone at the next launch.
    expect(ADAPTER).not.toContain('createSecureSessionStore');
  });

  it('never touches AsyncStorage and never logs, in the adapter or the module', () => {
    for (const source of [ADAPTER, MODULE]) {
      // A use, not a mention: the comments say where the key must never go.
      expect(source).not.toMatch(/@react-native-async-storage|AsyncStorage\.\w+\(/);
      expect(source).not.toMatch(/console\./);
    }
  });

  it('draws the key from the cryptographic random source, and hard-codes none', () => {
    expect(ADAPTER).toContain('Crypto.getRandomBytesAsync(count)');
    expect(MODULE).not.toMatch(/Math\.random/);
    // No 64-hex-digit literal anywhere: a key in the source is not a key.
    for (const source of [ADAPTER, MODULE]) {
      expect(source).not.toMatch(/['"`][0-9a-f]{64}['"`]/i);
    }
  });
});
