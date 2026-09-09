import * as SecureStore from 'expo-secure-store';

import { createChunkedStore, createMemoryStore } from './chunked-storage.ts';
import type { KeyValueStore } from './chunked-storage.ts';

/**
 * The device-backed session store.
 *
 * Doc 2 section 19.2 requires the session to be held in the platform's secure
 * storage — the iOS keychain, Android EncryptedSharedPreferences — rather than
 * in AsyncStorage, which is a plain file any process with the app's sandbox
 * can read.
 *
 * `WHEN_UNLOCKED_THIS_DEVICE_ONLY` keeps the token off iCloud Keychain, so a
 * technician's session cannot appear on their personal iPad because both
 * devices share an Apple account, and keeps it unreadable while the device is
 * locked.
 */

const KEYCHAIN_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

/**
 * SecureStore only accepts alphanumerics, `.`, `-` and `_` in a key. Supabase
 * builds its own storage keys and is not obliged to stay inside that set, so
 * anything outside it is replaced rather than left to fail at write time.
 */
function safeKey(key: string): string {
  return key.replace(/[^A-Za-z0-9._-]/g, '_');
}

const deviceStore: KeyValueStore = {
  getItem: (key) => SecureStore.getItemAsync(safeKey(key), KEYCHAIN_OPTIONS),
  setItem: (key, value) => SecureStore.setItemAsync(safeKey(key), value, KEYCHAIN_OPTIONS),
  removeItem: (key) => SecureStore.deleteItemAsync(safeKey(key), KEYCHAIN_OPTIONS),
};

/**
 * The store Supabase persists the session into.
 *
 * On a device without secure hardware or with a corrupt keystore, SecureStore
 * throws. Falling back to memory means the session lasts until the app is
 * closed and then asks for a sign-in again — worse than persistence, far
 * better than an app that cannot be used at all, and it never downgrades to
 * writing a token somewhere unencrypted.
 */
export function createSecureSessionStore(): KeyValueStore {
  const fallback = createMemoryStore();
  let degraded = false;

  const guarded: KeyValueStore = {
    getItem: async (key) => {
      if (degraded) return fallback.getItem(key);
      try {
        return await deviceStore.getItem(key);
      } catch {
        degraded = true;
        return fallback.getItem(key);
      }
    },
    setItem: async (key, value) => {
      if (degraded) return fallback.setItem(key, value);
      try {
        await deviceStore.setItem(key, value);
      } catch {
        degraded = true;
        await fallback.setItem(key, value);
      }
    },
    removeItem: async (key) => {
      if (degraded) return fallback.removeItem(key);
      try {
        await deviceStore.removeItem(key);
      } catch {
        degraded = true;
        await fallback.removeItem(key);
      }
    },
  };

  return createChunkedStore(guarded);
}

/** Whether secure storage is actually available on this device. */
export async function isSecureStoreAvailable(): Promise<boolean> {
  try {
    return await SecureStore.isAvailableAsync();
  } catch {
    return false;
  }
}
