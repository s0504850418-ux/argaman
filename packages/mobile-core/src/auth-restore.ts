import { isAuthRetryableFetchError } from '@supabase/supabase-js';
import type { AuthChangeEvent, Session } from '@supabase/supabase-js';

import { ApiClientError } from '@argaman/api-client';
import type { CurrentActor } from '@argaman/api-client';
import type { SignOutScope } from '@argaman/shared-types';

import { classifyMeFailure, resolveIdentity } from './bootstrap.ts';
import type { BootstrapStore, IdentityResolution, MeOutcome } from './bootstrap.ts';
import type { KeyValueStore } from './chunked-storage.ts';

/**
 * Telling a session that cannot be refreshed *right now* from one that is over.
 *
 * A technician's access token lives half an hour. A phone left overnight and opened
 * in a basement therefore holds an expired access token and a perfectly good
 * refresh token it cannot use until the radio comes back. What supabase-js
 * does with that is precise, and it is the whole of the problem:
 *
 *   * the refresh fails with an `AuthRetryableFetchError`, so the library
 *     **keeps the session in storage** — it only removes one on a refusal;
 *   * but `getSession()` answers `{ session: null, error }`, and
 *     `onAuthStateChange` fires `INITIAL_SESSION` with `null`.
 *
 * A provider that reads that `null` as "signed out" throws away the field
 * record and shows the sign-in form to a technician who is still signed in and
 * cannot sign in again, because there is no network. That is QA finding D1.
 *
 * So `null` is never taken at its word here. Storage is asked as well:
 *
 *   * a session in storage **and** a retryable failure — the network, or the
 *     auth server's own 5xx — is `refresh_pending`: the person is still this
 *     person, and the field surface may open on the cached record;
 *   * anything else is `signed_out`. A refusal from the auth server — 400,
 *     401, 403, a revoked or reused refresh token, a banned account — is not
 *     retryable, the library removes the session, and nothing here second-
 *     guesses that. **A refusal is never offline.**
 *
 * Nothing in this file imports a native module, so the tests run it against
 * the real supabase-js client in Node rather than against a description of it.
 */

// ---------------------------------------------------------------------------
// The client's storage, named rather than defaulted
// ---------------------------------------------------------------------------

/**
 * The storage key supabase-js would choose on its own.
 *
 * Passed explicitly so the code that inspects storage and the client that
 * writes it cannot disagree. The formula is supabase-js's own default, so an
 * installation that already holds a session under it keeps it.
 */
export function authStorageKeyFor(supabaseUrl: string): string {
  return `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;
}

/** The auth options of the installed app. The tests build their client from these too. */
export function mobileAuthOptions(storage: KeyValueStore, storageKey: string) {
  return {
    storage,
    storageKey,
    // The refresh token rotates in the background so a technician working a
    // full day is never signed out mid-visit. The provider starts and stops
    // the ticker with the foreground.
    autoRefreshToken: true,
    persistSession: true,
    // There is no URL to detect a session in: an installed app signs in
    // through the form, not through a redirect.
    detectSessionInUrl: false,
    flowType: 'pkce' as const,
  };
}

/**
 * The auth server's statuses supabase-js already treats as "try again later"
 * (`NETWORK_ERROR_CODES` in auth-js): the session is kept on a refresh that
 * fails with one of these.
 */
const AUTH_JS_RETRYABLE_STATUSES: ReadonlySet<number> = new Set([
  500, 501, 502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 527, 528, 529, 530,
]);

/** Transient by definition, whatever auth-js makes of them. */
function isTransientStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

/**
 * The fetch the app's auth client uses: a transient failure of a token refresh
 * is reported to supabase-js as one it keeps the session through (QA low
 * finding 10).
 *
 * supabase-js keeps a stored session when a refresh fails with 500–504 or
 * 520–530 — a 500 was already safe. Every other failure it treats as a
 * refusal and, with the access token expired, **deletes the session**: a 429
 * from the auth rate limiter, a 408 from a proxy, a 507 or 511 from something
 * in between. None of those says the refresh token is bad. On a technician's
 * phone the difference is being signed out, in a basement, with no way to sign
 * in again until there is signal.
 *
 * So for a refresh-token request only, such a response reaches supabase-js as
 * a 503 with the same body. A real refusal — 400 or 401, a revoked, reused or
 * unknown refresh token, a banned account — passes through untouched and still
 * ends the session. Nothing else the client sends is rewritten.
 */
export function transientRefreshFailureFetch(base: typeof fetch): typeof fetch {
  return async (input, init) => {
    const response = await base(input, init);
    if (
      response.ok ||
      !isTransientStatus(response.status) ||
      AUTH_JS_RETRYABLE_STATUSES.has(response.status)
    ) {
      return response;
    }

    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
    const isRefresh =
      url.pathname.endsWith('/auth/v1/token') &&
      url.searchParams.get('grant_type') === 'refresh_token';
    if (!isRefresh) return response;

    const headers = new Headers(response.headers);
    headers.set('X-Argaman-Original-Status', String(response.status));
    return new Response(await response.text(), {
      status: 503,
      statusText: 'Service Unavailable',
      headers,
    });
  };
}

interface PersistedSession {
  refresh_token: string;
  /** Seconds since the epoch, as supabase-js stores it. */
  expires_at?: number;
  user: { id: string };
}

/**
 * supabase-js refreshes a token this close to expiry rather than use it
 * (`EXPIRY_MARGIN_MS` in auth-js: three ticks of thirty seconds).
 */
const REFRESH_MARGIN_MS = 90_000;

/** Whether supabase-js would try to refresh this session before handing it out. */
function needsRefresh(session: PersistedSession, now: number): boolean {
  if (typeof session.expires_at !== 'number') return false;
  return session.expires_at * 1000 - now < REFRESH_MARGIN_MS;
}

function isPersistedSession(value: unknown): value is PersistedSession {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  const user = record['user'];
  return (
    typeof record['refresh_token'] === 'string' &&
    record['refresh_token'] !== '' &&
    typeof user === 'object' &&
    user !== null &&
    typeof (user as Record<string, unknown>)['id'] === 'string'
  );
}

/** The session supabase-js has on disk, whether or not it can currently use it. */
export async function readPersistedSession(
  storage: KeyValueStore,
  storageKey: string,
): Promise<PersistedSession | null> {
  const raw = await storage.getItem(storageKey);
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPersistedSession(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// What the auth client is asked for
// ---------------------------------------------------------------------------

/** The slice of `supabase.auth` this file uses. The real client satisfies it. */
export interface AuthSurface {
  getSession: () => Promise<{ data: { session: Session | null }; error: unknown }>;
  signOut: (options: { scope: SignOutScope }) => Promise<{ error: unknown }>;
}

export type RestoredSession =
  /** A usable session: the access token is valid, or was just refreshed. */
  | { kind: 'active'; session: Session }
  /** Signed in, but the token cannot be refreshed until the network returns. */
  | { kind: 'refresh_pending'; authUserId: string }
  /** No session, or one the auth server refused. */
  | { kind: 'signed_out' };

export interface RestoreOptions {
  /**
   * Whether the network is there. When it plainly is not and the stored token
   * needs refreshing, the refresh is not attempted at all.
   *
   * supabase-js retries a refresh that failed on the network, with backoff, for
   * about 25 seconds before answering. Asking it on a cold start in a basement
   * would hold a technician on a spinner for that long before the field
   * surface opens. No server is asked, so no refusal can be missed: the refresh
   * happens when the radio returns, and a refusal then ends the session.
   */
  isReachable?: (() => Promise<boolean>) | undefined;
}

export async function restoreSession(
  auth: AuthSurface,
  storage: KeyValueStore,
  storageKey: string,
  options: RestoreOptions = {},
): Promise<RestoredSession> {
  if (options.isReachable !== undefined) {
    const persisted = await readPersistedSession(storage, storageKey);
    if (persisted !== null && needsRefresh(persisted, Date.now())) {
      const reachable = await options.isReachable().catch(() => true);
      if (!reachable) return { kind: 'refresh_pending', authUserId: persisted.user.id };
    }
  }

  let failure: unknown;
  try {
    const { data, error } = await auth.getSession();
    if (data.session !== null) return { kind: 'active', session: data.session };
    failure = error;
  } catch (thrown: unknown) {
    failure = thrown;
  }

  // Both conditions, not either. A retryable error with nothing stored is a
  // phone that was never signed in; a stored session after a refusal is one
  // the library is about to remove.
  if (failure !== null && failure !== undefined && isAuthRetryableFetchError(failure)) {
    const persisted = await readPersistedSession(storage, storageKey);
    if (persisted !== null) return { kind: 'refresh_pending', authUserId: persisted.user.id };
  }

  return { kind: 'signed_out' };
}

/**
 * The access token for an API request.
 *
 * A token that could not be refreshed because of the network is a network
 * failure, and is reported as one. Returning `null` instead would send the
 * request with no `Authorization` header; the server would answer 401, and a
 * 401 is — correctly — read as a revoked session. A flaky connection would sign
 * a technician out and wipe their unsent work.
 */
export async function accessTokenFor(auth: AuthSurface): Promise<string | null> {
  let failure: unknown;
  try {
    const { data, error } = await auth.getSession();
    if (data.session !== null) return data.session.access_token;
    failure = error;
  } catch (thrown: unknown) {
    failure = thrown;
  }

  if (failure !== null && failure !== undefined && isAuthRetryableFetchError(failure)) {
    throw new ApiClientError('NETWORK_ERROR', 'לא ניתן להתחבר לשרת. בדקו את החיבור לרשת.');
  }
  return null;
}

/**
 * What the provider does with an auth event.
 *
 *   * `adopt` — a session arrived or rotated.
 *   * `end`   — the library removed the session: a sign-out here, a refusal on
 *               refresh, a global sign-out from another device noticed at the
 *               next refresh. The field record goes with it.
 *   * `ignore` — `INITIAL_SESSION` with `null`. It is the event that carries
 *               the misleading `null` above; the provider's own explicit
 *               restore decides instead, with storage in hand.
 */
export type AuthEventEffect = 'adopt' | 'end' | 'ignore';

export function authEventEffect(event: AuthChangeEvent, session: Session | null): AuthEventEffect {
  if (session !== null) return 'adopt';
  if (event === 'INITIAL_SESSION') return 'ignore';
  return 'end';
}

// ---------------------------------------------------------------------------
// Resolving who is holding the phone, once there is a session to resolve
// ---------------------------------------------------------------------------

export interface LaunchInput {
  auth: AuthSurface;
  storage: KeyValueStore;
  storageKey: string;
  bootstrap: BootstrapStore;
  /** The session the provider holds, or null while a refresh is pending. */
  session: Session | null;
  /** The auth user the provider believes it has. Required when `session` is null. */
  authUserId: string;
  isReachable: () => Promise<boolean>;
  fetchMe: () => Promise<CurrentActor>;
  now: Date;
}

export type LaunchResult =
  /** A pending refresh succeeded. Adopt the session; the next pass asks the server. */
  | { kind: 'session_restored'; session: Session }
  /** The stored session turned out to be over. The record has been cleared. */
  | { kind: 'signed_out' }
  /** An identity decision, with the record already written or cleared to match. */
  | { kind: 'identity'; outcome: IdentityResolution };

/**
 * The provider's identity pass, without React.
 *
 * Kept here so the sequence the app actually runs is the one the tests run:
 * restore, read the record, ask the server only with a usable token, resolve,
 * and keep the record in step with the answer.
 */
export async function resolveLaunchIdentity(input: LaunchInput): Promise<LaunchResult> {
  const { auth, storage, storageKey, bootstrap, authUserId, now } = input;

  const reachable = await input.isReachable().catch(() => true);
  let usable = input.session !== null;

  if (!usable && reachable) {
    // The radio is back, or never went: try the refresh again before deciding.
    const restored = await restoreSession(auth, storage, storageKey);
    if (restored.kind === 'active') return { kind: 'session_restored', session: restored.session };
    if (restored.kind === 'signed_out') {
      await bootstrap.clear();
      return { kind: 'signed_out' };
    }
    usable = false;
  }

  const cached = await bootstrap.read();

  let me: MeOutcome;
  if (!reachable || !usable) {
    // No usable token means no request. Asking the server without one would
    // manufacture exactly the 401 that must never be mistaken for offline.
    me = { ok: false, failure: 'offline' };
  } else {
    try {
      me = { ok: true, actor: await input.fetchMe() };
    } catch (thrown: unknown) {
      const failure = classifyMeFailure(thrown);
      me = failure === 'error' ? { ok: false, failure, error: thrown } : { ok: false, failure };
    }
  }

  const outcome = resolveIdentity({ authUserId, cached, me, now });

  if (outcome.kind === 'online') {
    if (outcome.bootstrap === null) await bootstrap.clear();
    else await bootstrap.write(outcome.bootstrap);
  } else if (outcome.kind === 'unresolved' && outcome.clearBootstrap) {
    await bootstrap.clear();
  }

  return { kind: 'identity', outcome };
}

// ---------------------------------------------------------------------------
// Leaving
// ---------------------------------------------------------------------------

/**
 * Signs out, and makes sure this device holds no session afterwards.
 *
 * supabase-js removes the local session inside `signOut` — except when it
 * cannot load the session in the first place, which is exactly the offline,
 * expired-token case: it returns the refresh error and leaves the session on
 * disk. A person who pressed "sign out" in a basement would find themselves
 * signed back in at the next launch. So the storage is checked afterwards, and
 * whatever the library left is removed here.
 *
 * The scope is the caller's to name. With no network the server-side revocation
 * does not happen for either scope; the local half always does.
 */
export async function signOutOfDevice(
  auth: AuthSurface,
  storage: KeyValueStore,
  storageKey: string,
  scope: SignOutScope,
): Promise<void> {
  try {
    await auth.signOut({ scope });
  } catch {
    // The local half below happens regardless; that is the point of it.
  }

  if ((await storage.getItem(storageKey)) !== null) {
    await storage.removeItem(storageKey);
    await storage.removeItem(`${storageKey}-user`);
    await storage.removeItem(`${storageKey}-code-verifier`);
  }
}
