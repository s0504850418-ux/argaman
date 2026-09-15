import { createClient } from '@supabase/supabase-js';

import {
  authStorageKeyFor,
  mobileAuthOptions,
  transientRefreshFailureFetch,
} from './auth-restore.ts';
import type { KeyValueStore } from './chunked-storage.ts';
import { createSecureSessionStore } from './secure-storage.ts';

/**
 * The Supabase client for an installed app.
 *
 * Only the anon key is ever passed here. Security comes from RLS and from the
 * API-layer permission matrix, not from the key being secret — the service
 * role key would bypass both and must never reach a device
 * (PRE_IMPLEMENTATION_CHECKLIST.md section 4).
 *
 * The client is used for authentication only. Every business read and write
 * goes through the API layer, per API_CONTRACTS.md section 1, so that pricing,
 * state transitions and audit entries cannot be bypassed by a client talking
 * to tables directly.
 */

export interface MobileSupabaseConfig {
  url: string;
  anonKey: string;
  /**
   * Where the session is persisted. The provider passes the instance it also
   * inspects, so that "is a session still stored?" is asked of the same store
   * the client wrote — including its in-memory fallback on a device whose
   * keystore is broken.
   */
  storage?: KeyValueStore | undefined;
}

/*
 * The return type is inferred rather than written as `SupabaseClient`, whose
 * default generic parameters do not match what `createClient` actually
 * returns; annotating it widens the client to `any` at the boundary.
 */
export function createMobileSupabaseClient(config: MobileSupabaseConfig) {
  const storage = config.storage ?? createSecureSessionStore();
  // The options live in `auth-restore.ts` so the tests build their client from
  // exactly these, and the storage key is named rather than left to default.
  return createClient(config.url, config.anonKey, {
    auth: mobileAuthOptions(storage, authStorageKeyFor(config.url)),
    // A transient refresh failure must not delete the session (auth-restore.ts).
    global: { fetch: transientRefreshFailureFetch((input, init) => fetch(input, init)) },
  });
}

/** The concrete client type, so consumers need not restate the generics. */
export type MobileSupabaseClient = ReturnType<typeof createMobileSupabaseClient>;
