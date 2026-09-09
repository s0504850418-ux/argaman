import { createClient } from '@supabase/supabase-js';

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
}

/*
 * The return type is inferred rather than written as `SupabaseClient`, whose
 * default generic parameters do not match what `createClient` actually
 * returns; annotating it widens the client to `any` at the boundary.
 */
export function createMobileSupabaseClient(config: MobileSupabaseConfig) {
  return createClient(config.url, config.anonKey, {
    auth: {
      storage: createSecureSessionStore(),
      // The refresh token rotates in the background so a technician working a
      // full day is never signed out mid-visit.
      autoRefreshToken: true,
      persistSession: true,
      // There is no URL to detect a session in: an installed app signs in
      // through the form, not through a redirect.
      detectSessionInUrl: false,
      flowType: 'pkce',
    },
  });
}

/** The concrete client type, so consumers need not restate the generics. */
export type MobileSupabaseClient = ReturnType<typeof createMobileSupabaseClient>;
