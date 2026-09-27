import { randomUUID } from 'node:crypto';

import type { Pool } from 'pg';

/**
 * The second factor, as the suite sets it up (Doc 2 §19.2).
 *
 * Two things a test needs and cannot get from a bare auth user id:
 *
 *   * **A session at a stated level.** Production reads the `aal` claim of the
 *     token Supabase Auth has verified; the harness (`tests/helpers/api.ts`)
 *     reads the same claim with the same function, from a token minted here.
 *     Unsigned, because the harness does not verify signatures — verifying
 *     Supabase's signature would test Supabase — and everything downstream of
 *     the claim is the production code.
 *   * **A factor that exists.** Supabase keeps factors in `auth.mfa_factors`,
 *     in the same database the API reads; the bootstrap models that table and
 *     this writes to it the way Supabase Auth does after a verification.
 */

export type TestAssurance = 'aal1' | 'aal2';

/** An access token for this auth user at this level, as the harness reads one. */
export function accessTokenFor(authUserId: string, aal: TestAssurance = 'aal1'): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const amr =
    aal === 'aal2'
      ? [
          { method: 'totp', timestamp: now },
          { method: 'password', timestamp: now },
        ]
      : [{ method: 'password', timestamp: now }];
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
    sub: authUserId,
    role: 'authenticated',
    aal,
    amr,
    exp: now + 1800,
    // No session_id: like a bare id, it names a caller whose session the
    // harness does not model, so the router's session check (session.ts) has
    // nothing to look up. Session revocation is proven in
    // session-revocation.test.ts; this token is about the level. Production
    // refuses a token with no session_id before it reaches the router.
  })}.unsigned`;
}

/** A factor row, as Supabase Auth writes one. Non-credential columns only, like the fixture. */
export async function addFactor(
  db: Pool,
  authUserId: string,
  options: { status?: 'verified' | 'unverified'; type?: 'totp' | 'phone' } = {},
): Promise<string> {
  const id = randomUUID();
  await db.query(
    `insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status)
     values ($1, $2, $3, $4::auth.factor_type, $5::auth.factor_status)`,
    [
      id,
      authUserId,
      `factor-${id.slice(0, 8)}`,
      options.type ?? 'totp',
      options.status ?? 'verified',
    ],
  );
  return id;
}

export async function factorIdsOf(db: Pool, authUserId: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `select id from auth.mfa_factors where user_id = $1 order by created_at, id`,
    [authUserId],
  );
  return rows.map((row) => row.id);
}
