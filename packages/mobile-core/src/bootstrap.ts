import { ApiClientError } from '@argaman/api-client';
import type { CurrentActor, CurrentEmployee } from '@argaman/api-client';

import type { KeyValueStore } from './chunked-storage.ts';
import { isOffline, isSessionEnded } from './errors.ts';

/**
 * Who this phone belongs to, when the server cannot be asked.
 *
 * A technician signs in once, online, and the Supabase session is kept in the
 * platform's secure store; on every later launch it is restored without a
 * password. What the session does not carry is *who that is here*: the role
 * comes from `GET /me`, and a phone in a basement cannot ask. So, at every
 * successful online resolution of a field role, the app keeps the smallest
 * record that lets it recognise the same person later — the auth user id the
 * session belongs to, the employee id, a name and the role — in the same
 * secure store the session lives in, never in AsyncStorage.
 *
 * Three things this record is not:
 *
 *   * It is not an authorization. It routes the app to the field surface and
 *     opens the encrypted cache; every request still carries the session's
 *     token, and the API and RLS still decide. The moment the network is back
 *     the server's answer replaces it.
 *   * It is not for anyone but a field role. The office, the owner and the
 *     customer roles never get one, so nothing lets them into offline mode.
 *   * It has no expiry of its own. No specification defines one, and inventing
 *     a number here would be a rule nobody decided. The session's own refresh
 *     lifetime and the server's word on reconnect are the bounds.
 *
 * Everything here is pure: what to conclude from a session, a cached record
 * and the server's answer or its failure. The provider only carries out the
 * conclusion.
 */

export const FIELD_ROLES = ['technician', 'senior_technician'] as const;

export type FieldRole = (typeof FIELD_ROLES)[number];

export function isFieldRole(role: string): role is FieldRole {
  return (FIELD_ROLES as readonly string[]).includes(role);
}

export interface FieldBootstrap {
  version: 1;
  /** The Supabase auth user the session must belong to. */
  auth_user_id: string;
  employee_id: string;
  full_name: string;
  role: FieldRole;
  /** When the server last confirmed this. Informational; it expires nothing. */
  confirmed_at: string;
}

/** The record to keep for this identity, or null for anyone who is not a field role. */
export function fieldBootstrapFor(
  authUserId: string,
  actor: CurrentActor,
  now: Date,
): FieldBootstrap | null {
  if (actor.actor_type !== 'employee' || !isFieldRole(actor.role)) return null;
  return {
    version: 1,
    auth_user_id: authUserId,
    employee_id: actor.id,
    full_name: actor.full_name,
    role: actor.role,
    confirmed_at: now.toISOString(),
  };
}

/**
 * The identity the field surface runs on when the record is all there is.
 *
 * The tenant scope is left empty on purpose. It is the server's, nothing on
 * the field surface reads it, and a stale copy would only ever be wrong in the
 * one direction that matters.
 */
export function actorFromBootstrap(bootstrap: FieldBootstrap): CurrentEmployee {
  return {
    actor_type: 'employee',
    id: bootstrap.employee_id,
    full_name: bootstrap.full_name,
    role: bootstrap.role,
    customer_id: null,
    customer_name: null,
    all_sites: false,
    site_ids: [],
  };
}

/** Whether a cached record may stand in for this session's user. */
export function bootstrapMatches(bootstrap: FieldBootstrap | null, authUserId: string): boolean {
  return (
    bootstrap !== null &&
    bootstrap.version === 1 &&
    bootstrap.auth_user_id === authUserId &&
    isFieldRole(bootstrap.role)
  );
}

/**
 * What a failed `GET /me` means.
 *
 *   * `offline` — the network, not the request. The only failure that may fall
 *     back to the cached record.
 *   * `revoked` — the session is dead, the account is disabled, or the server
 *     refuses this identity. Never offline: the phone was told no.
 *   * `error` — anything else: a server fault, a malformed answer. Not offline
 *     either; the identity is unknown until it can be asked again.
 */
export type MeFailure = 'offline' | 'revoked' | 'error';

const REFUSAL_CODES: readonly string[] = [
  'ROLE_NOT_PERMITTED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CROSS_TENANT_ACCESS_DENIED',
];

export function classifyMeFailure(error: unknown): MeFailure {
  if (isOffline(error)) return 'offline';
  if (isSessionEnded(error)) return 'revoked';
  if (error instanceof ApiClientError) {
    if (REFUSAL_CODES.includes(error.code)) return 'revoked';
    if (error.status === 401 || error.status === 403) return 'revoked';
  }
  return 'error';
}

export type MeOutcome =
  | { ok: true; actor: CurrentActor }
  | { ok: false; failure: 'offline' }
  | { ok: false; failure: 'revoked' }
  | { ok: false; failure: 'error'; error: unknown };

export type IdentityResolution =
  /** The server answered. Keep or clear the record accordingly. */
  | { kind: 'online'; actor: CurrentActor; bootstrap: FieldBootstrap | null }
  /** The server could not be reached, and this phone knows this field user. */
  | { kind: 'cached'; actor: CurrentEmployee; bootstrap: FieldBootstrap }
  /** No usable identity. The app waits with an explanation; nothing opens. */
  | {
      kind: 'unresolved';
      reason: 'offline_without_bootstrap' | 'user_mismatch' | 'error';
      error: unknown;
      /** True when the cached record belongs to somebody else and must go. */
      clearBootstrap: boolean;
    }
  /** The server said no, or the person is no longer a field role. Wipe and leave. */
  | { kind: 'sign_out'; reason: 'revoked' | 'role_changed' };

export function resolveIdentity(input: {
  authUserId: string;
  cached: FieldBootstrap | null;
  me: MeOutcome;
  now: Date;
}): IdentityResolution {
  const { authUserId, cached, me, now } = input;
  const cachedMatches = bootstrapMatches(cached, authUserId);

  if (me.ok) {
    const next = fieldBootstrapFor(authUserId, me.actor, now);
    if (cachedMatches && next === null) {
      // The phone knows a technician; the server says the account is now
      // something else. The cache and the record are that technician's and
      // must not survive the change of role.
      return { kind: 'sign_out', reason: 'role_changed' };
    }
    return { kind: 'online', actor: me.actor, bootstrap: next };
  }

  if (me.failure === 'revoked') return { kind: 'sign_out', reason: 'revoked' };

  if (me.failure === 'offline') {
    if (cachedMatches && cached !== null) {
      return { kind: 'cached', actor: actorFromBootstrap(cached), bootstrap: cached };
    }
    return {
      kind: 'unresolved',
      reason: cached === null ? 'offline_without_bootstrap' : 'user_mismatch',
      error: null,
      clearBootstrap: cached !== null,
    };
  }

  return { kind: 'unresolved', reason: 'error', error: me.error, clearBootstrap: false };
}

// ---------------------------------------------------------------------------
// The record's home
// ---------------------------------------------------------------------------

export interface BootstrapStore {
  read: () => Promise<FieldBootstrap | null>;
  write: (bootstrap: FieldBootstrap) => Promise<void>;
  clear: () => Promise<void>;
}

/** The key inside the secure store. Nothing else writes under it. */
export const BOOTSTRAP_KEY = 'argaman.field-bootstrap';

function isBootstrap(value: unknown): value is FieldBootstrap {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    record['version'] === 1 &&
    typeof record['auth_user_id'] === 'string' &&
    typeof record['employee_id'] === 'string' &&
    typeof record['full_name'] === 'string' &&
    typeof record['role'] === 'string' &&
    isFieldRole(record['role']) &&
    typeof record['confirmed_at'] === 'string'
  );
}

/**
 * Reads, writes and clears the record in a secure key-value store.
 *
 * Anything unreadable — a corrupt value, an older shape, a role that is not a
 * field role — is treated as absent and removed, so a bad record can never be
 * the thing that opens offline mode.
 */
export function createBootstrapStore(store: KeyValueStore, key = BOOTSTRAP_KEY): BootstrapStore {
  return {
    read: async () => {
      const raw = await store.getItem(key);
      if (raw === null) return null;
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        await store.removeItem(key);
        return null;
      }
      if (!isBootstrap(parsed)) {
        await store.removeItem(key);
        return null;
      }
      return parsed;
    },
    write: (bootstrap) => store.setItem(key, JSON.stringify(bootstrap)),
    clear: () => store.removeItem(key),
  };
}
