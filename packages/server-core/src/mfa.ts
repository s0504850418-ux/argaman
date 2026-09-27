import { API_ERROR_CODES, MFA_ROLES, isMfaRole } from '@argaman/shared-types';
import type { Actor, AuthAssuranceLevel, MfaRole, MfaState } from '@argaman/shared-types';

import type { SqlExecutor } from './database.ts';
import { ApiError } from './errors.ts';

/**
 * The second factor, enforced (Doc 2 §19.2: "מדיניות MFA — לפחות עבור הנהלה
 * ו-Super-admin … אינה יכולה להידחות").
 *
 * Supabase Auth does the cryptography: a person enrols a TOTP factor, answers
 * a challenge with the six digits their authenticator app shows, and from then
 * on the session's access token carries `aal: "aal2"`. A token without that
 * claim is `aal1` — a password and nothing else. What Supabase does not do is
 * refuse anything: every endpoint of this API would accept an `aal1` token
 * from an owner whose phone holds a factor, which makes the factor decoration.
 * This file is the refusal.
 *
 * **Where the two facts come from, and why.**
 *
 *   * *The session's level* comes from the verified access token's `aal`
 *     claim. It exists nowhere else: the level belongs to the session, not to
 *     the account, and the token is the session. The router reads it only
 *     after `authenticate` has had the token verified by Supabase Auth, so the
 *     claim is as trustworthy as the user id beside it.
 *   * *Whether the account has a verified factor* is read from
 *     `auth.mfa_factors` over the server's own connection — `id`, `user_id`,
 *     `factor_type` and `status` only, never `secret`. That table is Supabase's
 *     own record, in this same database, so there is one source of truth and
 *     no copy of it to drift: a factor enrolled on the web a minute ago counts
 *     on the phone's next request, and one deleted by a recovery code stops
 *     counting at once. The token cannot answer this question (a password-only
 *     token looks the same whether or not a factor exists), and trusting the
 *     client's `getAuthenticatorAssuranceLevel()` would be trusting the party
 *     the rule exists to hold. The read costs one indexed lookup
 *     (`mfa_factors_user_id_idx`), and only for a management request at `aal1`
 *     — a session that has answered its factor pays nothing.
 *
 * **The rule.** Only for the roles in `MFA_ROLES` (management); every other
 * role is untouched and pays no query.
 *
 *   * At `aal2`, everything is open.
 *   * At `aal1` with a verified factor, everything is refused with
 *     `MFA_REQUIRED` except what answering it needs (`challenge` routes: who am
 *     I, the MFA status, and redeeming a recovery code). This holds in every
 *     environment: a factor somebody chose to enrol is never decoration.
 *   * At `aal1` with no factor, a role the deployment lists as required
 *     (`ARGAMAN_MFA_REQUIRED_ROLES`, default: management in production only)
 *     is refused everything except what enrolment needs, with
 *     `MFA_ENROLLMENT_REQUIRED`. Enrolment itself is a Supabase call from the
 *     person's own session, so "what it needs" from this API is only knowing
 *     who is asking and what the status is.
 *   * Managing the factor itself (new recovery codes, removing a factor,
 *     resetting somebody else's) requires `aal2` whatever the deployment says:
 *     changing the lock is done with the key, not with the password alone.
 */

/**
 * How a route stands toward the rule.
 *
 *   * `challenge` — reachable at `aal1` in every state: what a person who has
 *     a factor but has not answered it yet must still be able to call.
 *   * `enrolment` — reachable by a role that must enrol and has not.
 *   * `aal2` — requires the second level from a management caller, whatever
 *     the deployment's enrolment switch says.
 *   * absent — the ordinary rule.
 */
export type MfaRouteAccess = 'challenge' | 'enrolment' | 'aal2';

export interface MfaGate {
  assurance: AuthAssuranceLevel;
  /** The roles this deployment requires to have a factor. */
  requiredRoles: readonly MfaRole[];
  access?: MfaRouteAccess | undefined;
}

/** A deployment that says nothing: `aal1`, nothing required. Fails closed for an enrolled owner. */
export const DEFAULT_MFA_GATE: MfaGate = { assurance: 'aal1', requiredRoles: [] };

/**
 * Whether the account holds a verified TOTP factor.
 *
 * Non-credential columns only. `factor_type` and `status` are compared as text
 * so the query reads the same against Supabase's enums and against anything
 * else that models them.
 */
export async function hasVerifiedTotpFactor(
  sql: SqlExecutor,
  authUserId: string,
): Promise<boolean> {
  const rows = await sql.query<{ enrolled: boolean }>(
    `select exists (
       select 1 from auth.mfa_factors
        where user_id = $1 and factor_type::text = 'totp' and status::text = 'verified'
     ) as enrolled`,
    [authUserId],
  );
  return rows[0]?.enrolled === true;
}

export interface MfaFactorSummary {
  id: string;
  factor_type: string;
  status: string;
  created_at: string;
}

/**
 * Every factor the account holds, of every type and status — for showing, and
 * for removing on a reset. Never the secret: the column is not selected.
 */
export async function listMfaFactors(
  sql: SqlExecutor,
  authUserId: string,
): Promise<MfaFactorSummary[]> {
  return sql.query<MfaFactorSummary>(
    `select id, factor_type::text as factor_type, status::text as status,
            to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as created_at
       from auth.mfa_factors
      where user_id = $1
      order by created_at`,
    [authUserId],
  );
}

/**
 * Where the caller stands. One query for a management caller at `aal1`, none
 * otherwise.
 */
export async function resolveMfaState(
  sql: SqlExecutor,
  actor: Actor,
  gate: MfaGate,
): Promise<MfaState> {
  if (actor.kind !== 'employee' || !isMfaRole(actor.role)) {
    return { applies: false, required: false, enrolled: null, step: 'none' };
  }

  const required = gate.requiredRoles.includes(actor.role);

  // At the second level there is nothing to decide, and nothing to read: the
  // session has already answered a factor.
  if (gate.assurance === 'aal2') {
    return { applies: true, required, enrolled: null, step: 'none' };
  }

  const enrolled = await hasVerifiedTotpFactor(sql, actor.authUserId);
  return {
    applies: true,
    required,
    enrolled,
    step: enrolled ? 'challenge' : required ? 'enrol' : 'none',
  };
}

/**
 * The refusal, as a pure decision so the whole matrix can be tested without a
 * database.
 */
export function assertMfaAccess(
  state: MfaState,
  gate: Pick<MfaGate, 'assurance' | 'access'>,
): void {
  if (!state.applies) return;
  if (gate.assurance === 'aal2') return;
  if (gate.access === 'challenge') return;

  if (state.step === 'challenge') {
    throw new ApiError(
      API_ERROR_CODES.MFA_REQUIRED,
      'נדרש קוד אימות מאפליקציית האימות כדי להמשיך.',
      { cause: 'management session at aal1 with a verified factor' },
    );
  }

  if (gate.access === 'aal2' || (state.step === 'enrol' && gate.access !== 'enrolment')) {
    throw new ApiError(
      API_ERROR_CODES.MFA_ENROLLMENT_REQUIRED,
      'יש להגדיר אימות דו-שלבי לחשבון לפני שממשיכים.',
      {
        cause:
          gate.access === 'aal2'
            ? 'managing the second factor requires aal2, and the account has no factor'
            : 'role requires a second factor and has none',
      },
    );
  }
}

/** The gate, as the request pipeline runs it: resolve, then refuse or pass. */
export async function enforceMfa(
  sql: SqlExecutor,
  actor: Actor,
  gate: MfaGate = DEFAULT_MFA_GATE,
): Promise<MfaState> {
  const state = await resolveMfaState(sql, actor, gate);
  assertMfaAccess(state, gate);
  return state;
}

// ---------------------------------------------------------------------------
// Reading the level from a verified token
// ---------------------------------------------------------------------------

/**
 * The `aal` claim of an access token, or `aal1`.
 *
 * Decodes without verifying, and is only ever called on a token the auth
 * server has just accepted (`authenticate` in the Edge Function asks Supabase
 * Auth first). Anything unreadable — a malformed token, a missing claim, a
 * value that is not exactly `aal2` — is the first level, so every doubt
 * resolves toward asking for the factor rather than skipping it.
 */
export function assuranceFromAccessToken(token: string): AuthAssuranceLevel {
  const payload = token.split('.')[1];
  if (payload === undefined || payload === '') return 'aal1';
  try {
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    const claims = JSON.parse(new TextDecoder().decode(bytes)) as { aal?: unknown };
    return claims.aal === 'aal2' ? 'aal2' : 'aal1';
  } catch {
    return 'aal1';
  }
}

/** The bearer token of a request, or null. */
export function bearerTokenOf(headers: Headers): string | null {
  const header = headers.get('Authorization');
  if (!header?.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  return token === '' ? null : token;
}

// ---------------------------------------------------------------------------
// Which roles a deployment requires to enrol
// ---------------------------------------------------------------------------

export interface MfaRequiredRolesDecision {
  roles: MfaRole[];
  /** `configured` when the variable named the roles; `default` when it was absent. */
  source: 'configured' | 'default';
  /** Entries that are not an MFA role, reported at start-up rather than silently dropped. */
  ignored: string[];
}

/**
 * The enrolment switch, per environment.
 *
 * `ARGAMAN_MFA_REQUIRED_ROLES` — a comma-separated list of roles, or `none`.
 * Absent (or empty), the environment decides: **production requires
 * management to enrol; every other environment does not**. Staging is off by
 * default for a stated reason: the deploy's smoke test and E2E suite sign in
 * as a Vault-held owner account with a password alone, and could not answer a
 * TOTP challenge until its secret is in Vault too (TESTING_STATUS.md, MFA).
 * An owner who enrols on Staging is still held to their factor — the switch
 * only decides whether *not having one* is allowed.
 *
 * Only roles in `MFA_ROLES` count; anything else is returned in `ignored` so
 * the start-up log can name the typo instead of quietly enforcing nothing.
 */
export function mfaRequiredRolesFor(input: {
  environment: string | undefined;
  configured: string | undefined;
}): MfaRequiredRolesDecision {
  const configured = input.configured?.trim() ?? '';
  if (configured === '') {
    return {
      roles: input.environment === 'production' ? [...MFA_ROLES] : [],
      source: 'default',
      ignored: [],
    };
  }

  if (configured.toLowerCase() === 'none') return { roles: [], source: 'configured', ignored: [] };

  const roles: MfaRole[] = [];
  const ignored: string[] = [];
  for (const entry of configured.split(',')) {
    const role = entry.trim();
    if (role === '') continue;
    if (isMfaRole(role)) {
      if (!roles.includes(role)) roles.push(role);
    } else {
      ignored.push(role);
    }
  }
  return { roles, source: 'configured', ignored };
}
