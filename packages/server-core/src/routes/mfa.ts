import { API_ERROR_CODES, MFA_RECOVERY_CODE_COUNT, isMfaRole } from '@argaman/shared-types';
import type { EmployeeActor, RequestContext } from '@argaman/shared-types';
import { noMfaBodySchema, redeemRecoveryCodeSchema } from '@argaman/shared-validation';
import type { NoMfaBodyInput, RedeemRecoveryCodeInput } from '@argaman/shared-validation';

import { assertAuthorized } from '../authorization.ts';
import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import type { Database, SqlExecutor } from '../database.ts';
import { ApiError } from '../errors.ts';
import { success } from '../http.ts';
import { requireIdentity } from '../identity.ts';
import type { IdentityPort } from '../identity.ts';
import { listMfaFactors } from '../mfa.ts';
import {
  generateRecoveryCodes,
  hashRecoveryCode,
  normalizeRecoveryCode,
  verifyRecoveryCode,
} from '../recovery-codes.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * The second factor's own endpoints (Doc 2 §19.2).
 *
 * Enrolling a factor and answering its challenge are Supabase Auth calls made
 * from the person's own session; nothing about a TOTP secret or a six-digit
 * code passes through this API. What is here is what Supabase does not do:
 *
 *   * `GET /me/mfa` — where the caller stands, for the security screen.
 *   * `POST /me/mfa/recovery-codes` — ten one-time codes, shown once; any
 *     earlier set is void. At `aal2` only.
 *   * `POST /me/mfa/recovery` — the way back in when the phone is gone: a
 *     session that has the password but not the factor spends one code, and
 *     the account's factors are removed at Supabase so it can enrol again.
 *     Rate-limited per account and audited, refusals included.
 *   * `DELETE /me/mfa/factors/:id` — removing one's own factor. At `aal2`.
 *   * `POST /employees/:id/mfa/reset` — management removing somebody else's
 *     factors, for an owner locked out with no codes left. At `aal2`, audited.
 *
 * None of these is idempotent in the router's sense, on purpose: a stored
 * replay of the recovery-code response would be a second copy of the codes in
 * `idempotency_keys`, in plain text. Generating is repeatable by calling
 * again, which voids the previous set; redeeming is single-use by nature.
 *
 * The recovery codes live in `public.mfa_recovery_codes` — hashed, one salt
 * each, RLS on and no client grant (migration 20260927430000). Only this
 * file reads or writes it.
 */

const NOT_AN_MFA_ROLE = 'אימות דו-שלבי זמין להנהלה בלבד.';
/** One message for a malformed, a wrong and a used code: none of the three may be told apart. */
const CODE_REFUSED = 'קוד השחזור שגוי או שכבר נעשה בו שימוש.';

/** The caller, when management; a refusal otherwise. */
function mfaEmployee(context: RequestContext): EmployeeActor {
  const { actor } = context;
  if (actor.kind !== 'employee' || !isMfaRole(actor.role)) {
    throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, NOT_AN_MFA_ROLE);
  }
  return actor;
}

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

async function recoveryCodeStats(
  sql: SqlExecutor,
  authUserId: string,
): Promise<{ remaining: number; generated_at: string | null }> {
  const rows = await sql.query<{ remaining: number; generated_at: string | null }>(
    `select count(*) filter (where used_at is null)::int as remaining,
            to_char(max(created_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as generated_at
       from public.mfa_recovery_codes
      where auth_user_id = $1`,
    [authUserId],
  );
  return { remaining: rows[0]?.remaining ?? 0, generated_at: rows[0]?.generated_at ?? null };
}

/**
 * Removes every factor the account holds, at the provider.
 *
 * Every type and every status, not only the verified TOTP one: a recovery or
 * a reset means "no second factor any more", and a stray unverified factor
 * would otherwise block re-enrolling under the same name. The list is read
 * from `auth.mfa_factors`, the same record the gate reads.
 */
async function removeAllFactors(
  sql: SqlExecutor,
  provider: IdentityPort,
  authUserId: string,
): Promise<number> {
  const factors = await listMfaFactors(sql, authUserId);
  for (const factor of factors) {
    await provider.deleteMfaFactor({ authUserId, factorId: factor.id });
  }
  return factors.length;
}

async function voidRecoveryCodes(sql: SqlExecutor, authUserId: string): Promise<number> {
  const rows = await sql.query<{ id: string }>(
    `delete from public.mfa_recovery_codes where auth_user_id = $1 returning id`,
    [authUserId],
  );
  return rows.length;
}

// ---------------------------------------------------------------------------
// GET /me/mfa
// ---------------------------------------------------------------------------

export const getMyMfaRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/me/mfa',
  mfa: 'challenge',
  handle: async ({ context, database, meta }) => {
    const assurance = context.assurance ?? 'aal1';
    const state = context.mfa ?? { applies: false, required: false, enrolled: null, step: 'none' };

    if (!state.applies || context.actor.kind !== 'employee') {
      return {
        status: 200,
        body: success(
          {
            applies: false,
            required: false,
            enrolled: false,
            assurance,
            step: 'none' as const,
            factors: [],
            recovery_codes: { remaining: 0, generated_at: null },
          },
          meta,
        ),
      };
    }

    const authUserId = context.actor.authUserId;
    const factors = (await listMfaFactors(database, authUserId)).filter(
      (factor) => factor.factor_type === 'totp' && factor.status === 'verified',
    );

    return {
      status: 200,
      headers: NO_STORE,
      body: success(
        {
          applies: true,
          required: state.required,
          enrolled: factors.length > 0,
          assurance,
          step: state.step,
          factors: factors.map((factor) => ({ id: factor.id, created_at: factor.created_at })),
          recovery_codes: await recoveryCodeStats(database, authUserId),
        },
        meta,
      ),
    };
  },
};

// ---------------------------------------------------------------------------
// POST /me/mfa/recovery-codes
// ---------------------------------------------------------------------------

export const generateRecoveryCodesRoute: RouteDefinition<NoMfaBodyInput, never> = {
  method: 'POST',
  pattern: '/me/mfa/recovery-codes',
  bodySchema: noMfaBodySchema,
  mfa: 'aal2',
  handle: async ({ context, database, meta }) => {
    const actor = mfaEmployee(context);

    const factors = (await listMfaFactors(database, actor.authUserId)).filter(
      (factor) => factor.factor_type === 'totp' && factor.status === 'verified',
    );
    if (factors.length === 0) {
      throw new ApiError(
        API_ERROR_CODES.CONFLICT,
        'אין לחשבון אימות דו-שלבי פעיל, ולכן אין למה ליצור קודי שחזור.',
      );
    }

    const codes = generateRecoveryCodes(MFA_RECOVERY_CODE_COUNT);
    // Hashed before the transaction opens: a hundred thousand rounds each is
    // not work to do while holding a connection in a transaction.
    const hashes: string[] = [];
    for (const code of codes) hashes.push(await hashRecoveryCode(normalizeRecoveryCode(code)!));

    const generatedAt = await database.transaction(async (tx) => {
      const voided = await voidRecoveryCodes(tx, actor.authUserId);
      const rows = await tx.query<{ created_at: string }>(
        `insert into public.mfa_recovery_codes (auth_user_id, code_hash)
         select $1, hash from unnest($2::text[]) as hash
         returning to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as created_at`,
        [actor.authUserId, hashes],
      );
      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.MFA_RECOVERY_CODES_GENERATED,
        entityType: 'employees',
        entityId: actor.employeeId,
        // Counts only. A code, or its hash, never reaches the audit log.
        previousValue: { codes_voided: voided },
        newValue: { codes_issued: codes.length },
      });
      return rows[0]!.created_at;
    });

    return {
      status: 201,
      headers: NO_STORE,
      body: success({ codes, generated_at: generatedAt }, meta),
    };
  },
};

// ---------------------------------------------------------------------------
// POST /me/mfa/recovery
// ---------------------------------------------------------------------------

async function refuseCode(
  database: Database,
  context: RequestContext,
  employeeId: string,
  reason: 'malformed' | 'no_match' | 'already_used',
): Promise<never> {
  /*
   * Recorded outside any transaction, so the entry survives the refusal it
   * describes. A person guessing codes is exactly what the audit log is for;
   * the rate limit has already counted the attempt.
   */
  await writeAuditEntry(database, context, {
    action: AUDIT_ACTIONS.MFA_RECOVERY_CODE_REJECTED,
    entityType: 'employees',
    entityId: employeeId,
    newValue: { reason },
  });
  throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, CODE_REFUSED, {
    field: 'code',
    cause: `recovery code refused: ${reason}`,
  });
}

export const redeemRecoveryCodeRoute: RouteDefinition<RedeemRecoveryCodeInput, never> = {
  method: 'POST',
  pattern: '/me/mfa/recovery',
  bodySchema: redeemRecoveryCodeSchema,
  mfa: 'challenge',
  handle: async ({ context, database, identity, body, meta }) => {
    const actor = mfaEmployee(context);
    // Before anything is spent: a deployment that cannot remove a factor must
    // not use up a code trying.
    const provider = requireIdentity(identity);

    const normalized = normalizeRecoveryCode(body.code);
    if (normalized === null) return refuseCode(database, context, actor.employeeId, 'malformed');

    const candidates = await database.query<{ id: string; code_hash: string }>(
      `select id, code_hash from public.mfa_recovery_codes
        where auth_user_id = $1 and used_at is null
        order by created_at, id`,
      [actor.authUserId],
    );

    let matched: string | null = null;
    for (const candidate of candidates) {
      if (await verifyRecoveryCode(normalized, candidate.code_hash)) {
        matched = candidate.id;
        break;
      }
    }
    if (matched === null) return refuseCode(database, context, actor.employeeId, 'no_match');

    // Spent in its own statement, conditionally, so two requests racing with
    // the same code cannot both have it.
    const spent = await database.query<{ id: string }>(
      `update public.mfa_recovery_codes set used_at = now()
        where id = $1 and used_at is null
        returning id`,
      [matched],
    );
    if (spent[0] === undefined) {
      return refuseCode(database, context, actor.employeeId, 'already_used');
    }

    let removed: number;
    try {
      removed = await removeAllFactors(database, provider, actor.authUserId);
    } catch (error) {
      /*
       * The provider failed after the code was spent. Handing the code back is
       * the honest outcome: nothing was recovered, and a person with one code
       * left must not lose it to somebody else's outage.
       */
      await database.query(`update public.mfa_recovery_codes set used_at = null where id = $1`, [
        matched,
      ]);
      throw new ApiError(
        API_ERROR_CODES.UPSTREAM_PROVIDER_UNAVAILABLE,
        'לא ניתן היה להסיר את האימות הדו-שלבי כרגע. הקוד לא נוצל — נסו שוב בעוד מספר דקות.',
        { cause: error },
      );
    }

    await database.transaction(async (tx) => {
      // The recovery ends the second factor, and the codes that belonged to
      // it: re-enrolling issues a new set.
      const voided = await voidRecoveryCodes(tx, actor.authUserId);
      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.MFA_RECOVERY_CODE_USED,
        entityType: 'employees',
        entityId: actor.employeeId,
        newValue: { factors_removed: removed, codes_voided: voided },
      });
    });

    return {
      status: 200,
      headers: NO_STORE,
      body: success(
        {
          recovered: true,
          factors_removed: removed,
          // What comes next: enrol again, now if the deployment requires it.
          step: context.mfa?.required === true ? ('enrol' as const) : ('none' as const),
        },
        meta,
      ),
    };
  },
};

// ---------------------------------------------------------------------------
// DELETE /me/mfa/factors/:id
// ---------------------------------------------------------------------------

export const removeMyMfaFactorRoute: RouteDefinition<never, never> = {
  method: 'DELETE',
  pattern: '/me/mfa/factors/:id',
  mfa: 'aal2',
  handle: async ({ context, database, identity, params, meta }) => {
    const actor = mfaEmployee(context);
    const provider = requireIdentity(identity);
    const factorId = params['id']!;

    const factors = await listMfaFactors(database, actor.authUserId);
    if (!factors.some((factor) => factor.id === factorId)) {
      // Somebody else's factor and no factor at all read the same.
      throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'הגורם לאימות לא נמצא.');
    }

    await provider.deleteMfaFactor({ authUserId: actor.authUserId, factorId });

    const stillEnrolled = factors.some(
      (factor) =>
        factor.id !== factorId && factor.factor_type === 'totp' && factor.status === 'verified',
    );

    await database.transaction(async (tx) => {
      const voided = stillEnrolled ? 0 : await voidRecoveryCodes(tx, actor.authUserId);
      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.MFA_FACTOR_REMOVED,
        entityType: 'employees',
        entityId: actor.employeeId,
        newValue: { factor_id: factorId, codes_voided: voided },
      });
    });

    return {
      status: 200,
      body: success(
        {
          removed: true,
          enrolled: stillEnrolled,
          step:
            !stillEnrolled && context.mfa?.required === true
              ? ('enrol' as const)
              : ('none' as const),
        },
        meta,
      ),
    };
  },
};

// ---------------------------------------------------------------------------
// POST /employees/:id/mfa/reset
// ---------------------------------------------------------------------------

/**
 * Management resetting somebody's second factor.
 *
 * The answer to an owner who has lost the phone *and* the codes: another
 * `owner_admin`, at `aal2` themselves, removes the factors so the person can
 * sign in with their password and enrol again. The same authority as changing
 * somebody's role (`employees` U — owner_admin alone), and like it, audited.
 * When there is no second owner, the documented support procedure applies
 * (OPERATIONS.md, "A locked-out owner").
 */
export const resetEmployeeMfaRoute: RouteDefinition<NoMfaBodyInput, never> = {
  method: 'POST',
  pattern: '/employees/:id/mfa/reset',
  bodySchema: noMfaBodySchema,
  idempotent: true,
  mfa: 'aal2',
  handle: async ({ context, database, identity, params, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'employees',
      action: 'update',
    });
    const provider = requireIdentity(identity);

    const rows = await database.query<{ id: string; auth_user_id: string }>(
      `select id, auth_user_id from public.employees where id = $1 and deleted_at is null`,
      [params['id']!],
    );
    const target = rows[0];
    if (target === undefined) throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'העובד לא נמצא.');

    const removed = await removeAllFactors(database, provider, target.auth_user_id);

    await database.transaction(async (tx) => {
      const voided = await voidRecoveryCodes(tx, target.auth_user_id);
      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.MFA_RESET,
        entityType: 'employees',
        entityId: target.id,
        newValue: { factors_removed: removed, codes_voided: voided },
      });
    });

    return { status: 200, body: success({ factors_removed: removed }, meta) };
  },
};

export const mfaRoutes = [
  getMyMfaRoute,
  generateRecoveryCodesRoute,
  redeemRecoveryCodeRoute,
  removeMyMfaFactorRoute,
  resetEmployeeMfaRoute,
];
