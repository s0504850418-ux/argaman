import { API_ERROR_CODES } from '@argaman/shared-types';

import type { SqlExecutor } from './database.ts';
import { ApiError } from './errors.ts';

/**
 * Whether the session a token was issued for still exists.
 *
 * A Supabase access token is a signed JWT, and it stays cryptographically valid
 * until its `exp` — 1800 seconds after issue here (`supabase/config.toml`,
 * `jwt_expiry`). Signing out, "sign out of every device", a password change and
 * a disabled account all end the *session* — GoTrue deletes its row from
 * `auth.sessions` and the refresh tokens go with it — but none of them can
 * reach a token that has already been handed out. A check that only verified
 * the signature would therefore let a revoked phone keep working for up to half
 * an hour.
 *
 * So every request's token is checked against the session it names: the JWT's
 * `session_id` claim, looked up by primary key in `auth.sessions`, in the same
 * database the rest of the request reads. One indexed read per request, in
 * front of everything else, and nothing is cached: a cache would reopen exactly
 * the window this closes, and the lookup is cheaper than the actor query that
 * follows it.
 *
 * Why here as well as at Supabase. Today the Edge Function verifies the token
 * by asking Supabase Auth (`auth.getUser`), and GoTrue v2.197.0 — the version
 * Staging runs — refuses a token whose session row is gone
 * (`maybeLoadUserOrSession`, "Session from session_id claim in JWT does not
 * exist"). That is a property of how one adapter verifies, not of this system:
 * Staging signs with an asymmetric key (ES256, published at
 * `/auth/v1/.well-known/jwks.json`), so a token can be verified locally without
 * the round trip — and a local verification sees only the signature. This
 * check is what keeps revocation true whichever way the signature is checked,
 * and it is what the integration suite can prove against a real database.
 */

/** Who a verified token belongs to, and the session it was issued for. */
export interface VerifiedCaller {
  authUserId: string;
  /**
   * The token's `session_id` claim: the `auth.sessions` row it was issued for.
   *
   * Null only where the authenticator does not deal in sessions at all — the
   * integration harness's bare-id bearer. The production adapter refuses a
   * token that carries none (`supabase/functions/api/index.ts`), so null never
   * reaches this code from a real request.
   */
  sessionId: string | null;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The refusal. `UNAUTHENTICATED`, because that is what it is — the caller has
 * no live session — and because both apps already answer that code by signing
 * out (`mobile-core/src/errors.ts`, `offline-core/src/sync.ts`), exactly as
 * they answer the same refusal coming from Supabase itself.
 */
function sessionEnded(cause: string): ApiError {
  return new ApiError(API_ERROR_CODES.UNAUTHENTICATED, 'ההתחברות הסתיימה. יש להתחבר מחדש.', {
    cause,
  });
}

/**
 * Refuses a request whose session has ended.
 *
 * Ended means: no row (signed out here or everywhere, a password changed
 * elsewhere, revoked by a disablement), a row that belongs to somebody else,
 * or a row past its `not_after` (a time-boxed session). The comparison uses
 * the database clock, not the request's: a session's lifetime is real time,
 * and the request clock is the one tests move to exercise business windows.
 */
export async function assertSessionAlive(sql: SqlExecutor, caller: VerifiedCaller): Promise<void> {
  if (caller.sessionId === null) return;

  if (!UUID_PATTERN.test(caller.sessionId)) {
    // Supabase issues uuids; anything else cannot name a session.
    throw sessionEnded('session_id claim is not a uuid');
  }

  const rows = await sql.query<{ alive: boolean }>(
    `select (s.not_after is null or s.not_after > now()) as alive
       from auth.sessions s
      where s.id = $1::uuid and s.user_id = $2::uuid`,
    [caller.sessionId, caller.authUserId],
  );

  const row = rows[0];
  if (row === undefined) {
    throw sessionEnded(`no live session for auth user ${caller.authUserId}`);
  }
  if (!row.alive) {
    throw sessionEnded(`session of auth user ${caller.authUserId} is past its not_after`);
  }
}

/**
 * Ends every session an identity holds, in the caller's transaction.
 *
 * What GoTrue's own global sign-out does (`models.Logout`: `DELETE FROM
 * sessions WHERE user_id = ?`, with the refresh tokens removed by the foreign
 * key's `ON DELETE CASCADE`). Supabase's Admin API has no way to sign a user
 * out by id — only with that user's own token — so a disablement, which is an
 * administrator acting on somebody else, reaches the table directly.
 *
 * Used where `DECISIONS.md` section 21 says a person who has left is
 * "disabled, sessions and devices revoked". The account is refused on its next
 * request by `resolveActor` whether or not this runs; what this adds is that a
 * later re-enable does not bring a lost phone's session back to life.
 */
export async function revokeAllSessions(sql: SqlExecutor, authUserId: string): Promise<number> {
  const rows = await sql.query<{ id: string }>(
    `delete from auth.sessions where user_id = $1::uuid returning id`,
    [authUserId],
  );
  return rows.length;
}

/**
 * The `session_id` claim of a JWT whose signature has already been verified.
 *
 * Reads the payload only. Never call it on a token that has not been verified
 * by the caller — it is how the Edge Function adapter learns which session a
 * token it has just verified belongs to, nothing more.
 */
export function sessionIdOfVerifiedToken(token: string): string | null {
  const payload = token.split('.')[1];
  if (payload === undefined || payload === '') return null;
  try {
    const json = new TextDecoder().decode(base64UrlToBytes(payload));
    const claims = JSON.parse(json) as { session_id?: unknown };
    return typeof claims.session_id === 'string' && claims.session_id !== ''
      ? claims.session_id
      : null;
  } catch {
    return null;
  }
}

function base64UrlToBytes(value: string): Uint8Array {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
