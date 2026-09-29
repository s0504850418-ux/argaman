import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { RATE_LIMIT_POLICIES } from '@argaman/server-core';
import type { IdentityPort } from '@argaman/server-core';

import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  createCustomer,
  createCustomerUser,
  createEmployee,
  truncateAll,
} from '../helpers/factories.ts';
import { FAKE_SERVICE_ROLE_KEY, FakeGoTrue, plainSupabaseClient } from '../helpers/fake-gotrue.ts';
import type { FactorSink } from '../helpers/fake-gotrue.ts';
import { accessTokenFor, addFactor, factorIdsOf } from '../helpers/mfa.ts';
import { totp } from '../helpers/totp.ts';

/**
 * The second factor for management, enforced (Doc 2 §19.2: "מדיניות MFA —
 * לפחות עבור הנהלה ו-Super-admin … אינה יכולה להידחות").
 *
 * Against the real router, the real handlers and a real `auth.mfa_factors`
 * (modelled by the bootstrap with Supabase's own enums). A session's level is
 * the `aal` claim of its token, read by the same function production reads it
 * with; a factor is a row in the table Supabase keeps them in. The last block
 * drives the whole flow through supabase-js and the model of Supabase Auth, so
 * the level the API sees is the one a real client would carry.
 */

let pool: Pool;
/** Staging's policy: an enrolled owner is held to the factor; enrolling is not required. */
let api: TestApi;
/** Production's policy: management must enrol before doing anything else. */
let enforced: TestApi;
/** A deployment with no identity adapter. */
let unconfigured: TestApi;

let owner: { employeeId: string; authUserId: string };
let secondOwner: { employeeId: string; authUserId: string };
let office: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let senior: { employeeId: string; authUserId: string };
let customerOwner: { customerUserId: string; authUserId: string };

const aal1 = (who: { authUserId: string }) => accessTokenFor(who.authUserId, 'aal1');
const aal2 = (who: { authUserId: string }) => accessTokenFor(who.authUserId, 'aal2');

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
  enforced = createTestApi(pool, { mfaRequiredRoles: ['owner_admin'] });
  unconfigured = createTestApi(pool, { withoutIdentity: true });
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
  api.identity.factorDeletions.length = 0;
  enforced.identity.factorDeletions.length = 0;
  owner = await createEmployee(pool, 'owner_admin');
  secondOwner = await createEmployee(pool, 'owner_admin');
  office = await createEmployee(pool, 'office_staff');
  technician = await createEmployee(pool, 'technician');
  senior = await createEmployee(pool, 'senior_technician');
  const customerId = await createCustomer(pool, 'מאפיית הבוקר');
  customerOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
});

async function auditRows(action: string) {
  const { rows } = await pool.query<{
    entity_id: string;
    actor_employee_id: string;
    new_value: Record<string, unknown> | null;
    previous_value: Record<string, unknown> | null;
  }>(
    `select entity_id, actor_employee_id, new_value, previous_value
       from public.audit_log where action = $1 order by occurred_at, id`,
    [action],
  );
  return rows;
}

async function storedCodes(authUserId: string) {
  const { rows } = await pool.query<{ id: string; code_hash: string; used_at: string | null }>(
    `select id, code_hash, used_at from public.mfa_recovery_codes where auth_user_id = $1`,
    [authUserId],
  );
  return rows;
}

/** An enrolled owner at aal2 issuing their codes, as the security screen does after verifying. */
async function issueCodes(who: { authUserId: string }, client: TestApi = api): Promise<string[]> {
  const data = expectData<{ codes: string[] }>(
    await client.post('/me/mfa/recovery-codes', {}, { as: aal2(who) }),
  );
  return data.codes;
}

describe('the enforcement matrix', () => {
  it('refuses an enrolled owner at aal1 with MFA_REQUIRED, everywhere but the way to answer it', async () => {
    await addFactor(pool, owner.authUserId);

    for (const path of ['/sites', '/customers', '/financial-dashboard', '/business-summary']) {
      const call = await api.get(path, { as: aal1(owner) });
      expect(call.status, path).toBe(403);
      expect(errorCode(call), path).toBe('MFA_REQUIRED');
    }
    const write = await api.post('/leads', { business_name: 'x' }, { as: aal1(owner) });
    expect(errorCode(write)).toBe('MFA_REQUIRED');

    // Who am I, and what must I do: reachable, and says so.
    const me = expectData<{ role: string; mfa: { applies: boolean; step: string } }>(
      await api.get('/me', { as: aal1(owner) }),
    );
    expect(me.mfa).toEqual({ applies: true, step: 'challenge' });
    const status = expectData<{ step: string; enrolled: boolean; assurance: string }>(
      await api.get('/me/mfa', { as: aal1(owner) }),
    );
    expect(status).toMatchObject({ step: 'challenge', enrolled: true, assurance: 'aal1' });
  });

  it('lets the same owner through at aal2', async () => {
    await addFactor(pool, owner.authUserId);

    for (const path of ['/sites', '/customers', '/financial-dashboard', '/business-summary']) {
      expect((await api.get(path, { as: aal2(owner) })).status, path).toBe(200);
    }
    const me = expectData<{ mfa: { step: string } }>(await api.get('/me', { as: aal2(owner) }));
    expect(me.mfa.step).toBe('none');
  });

  it('holds an enrolled owner to the factor even where enrolment is not required', async () => {
    // `api` requires nobody to enrol (Staging's default); the factor still counts.
    await addFactor(pool, owner.authUserId);
    expect(errorCode(await api.get('/sites', { as: aal1(owner) }))).toBe('MFA_REQUIRED');
  });

  it('counts only a verified TOTP factor', async () => {
    await addFactor(pool, owner.authUserId, { status: 'unverified' });
    await addFactor(pool, owner.authUserId, { type: 'phone' });
    expect((await api.get('/sites', { as: aal1(owner) })).status).toBe(200);
  });

  it('leaves every other role alone, factor or none, whatever the switch says', async () => {
    for (const who of [office, technician, senior, customerOwner]) {
      await addFactor(pool, who.authUserId);
      for (const client of [api, enforced]) {
        const me = expectData<{ mfa: { applies: boolean; step: string } }>(
          await client.get('/me', { as: aal1(who) }),
        );
        expect(me.mfa).toEqual({ applies: false, step: 'none' });
        // Whatever the matrix answers them, it is not the second factor.
        for (const path of ['/sites', '/tickets', '/notifications']) {
          const code = errorCode(await client.get(path, { as: aal1(who) }));
          expect(['MFA_REQUIRED', 'MFA_ENROLLMENT_REQUIRED'], path).not.toContain(code);
        }
      }
    }
    expect((await enforced.get('/sites', { as: aal1(office) })).status).toBe(200);
    // The bare-id bearer every older test uses is aal1 and still works for them.
    expect((await api.get('/me', { as: technician.authUserId })).status).toBe(200);
  });

  it('with enrolment required, lets an owner with no factor reach only what enrolling needs', async () => {
    for (const path of ['/sites', '/business-summary', '/employees']) {
      const call = await enforced.get(path, { as: aal1(owner) });
      expect(call.status, path).toBe(403);
      expect(errorCode(call), path).toBe('MFA_ENROLLMENT_REQUIRED');
    }
    const me = expectData<{ mfa: { step: string } }>(
      await enforced.get('/me', { as: aal1(owner) }),
    );
    expect(me.mfa.step).toBe('enrol');
    const status = expectData<{ step: string; required: boolean; enrolled: boolean }>(
      await enforced.get('/me/mfa', { as: aal1(owner) }),
    );
    expect(status).toMatchObject({ step: 'enrol', required: true, enrolled: false });

    // Without the switch, the same owner works as before.
    expect((await api.get('/sites', { as: aal1(owner) })).status).toBe(200);
  });

  it('opens up once the owner has enrolled and answered', async () => {
    await addFactor(pool, owner.authUserId);
    expect((await enforced.get('/sites', { as: aal2(owner) })).status).toBe(200);
    expect(errorCode(await enforced.get('/sites', { as: aal1(owner) }))).toBe('MFA_REQUIRED');
  });

  it('asks nothing of the database for a session that has already answered', async () => {
    await addFactor(pool, owner.authUserId);
    // The factor table made unreadable: an aal2 request never reaches it.
    api.failNextQuery(/auth\.mfa_factors/);
    expect((await api.get('/sites', { as: aal2(owner) })).status).toBe(200);
    // The armed fault is still waiting, so the aal1 request is the one that meets it.
    expect((await api.get('/sites', { as: aal1(owner) })).status).toBe(500);
  });
});

describe('recovery codes', () => {
  it('issues ten at aal2, shows them once, and stores only salted hashes', async () => {
    await addFactor(pool, owner.authUserId);
    const response = await api.post('/me/mfa/recovery-codes', {}, { as: aal2(owner) });
    expect(response.status).toBe(201);
    expect(response.headers?.['Cache-Control']).toBe('no-store');
    const { codes } = expectData<{ codes: string[] }>(response);

    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const code of codes)
      expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){2}$/);

    const stored = await storedCodes(owner.authUserId);
    expect(stored).toHaveLength(10);
    const dump = JSON.stringify(stored);
    for (const code of codes) {
      expect(dump).not.toContain(code);
      expect(dump).not.toContain(code.replace(/-/g, ''));
    }
    for (const row of stored) expect(row.code_hash).toMatch(/^pbkdf2-sha256\$100000\$/);
    expect(new Set(stored.map((row) => row.code_hash.split('$')[2])).size).toBe(10);

    // The status shows how many are left, never the codes.
    const status = expectData<{ recovery_codes: { remaining: number } }>(
      await api.get('/me/mfa', { as: aal2(owner) }),
    );
    expect(status.recovery_codes.remaining).toBe(10);
    expect(JSON.stringify(status)).not.toContain(codes[0]!);

    const [audit] = await auditRows('mfa.recovery_codes_generated');
    expect(audit).toMatchObject({
      entity_id: owner.employeeId,
      actor_employee_id: owner.employeeId,
    });
    expect(audit!.new_value).toEqual({ codes_issued: 10 });
  });

  it('voids the old set when new codes are issued', async () => {
    await addFactor(pool, owner.authUserId);
    const first = await issueCodes(owner);
    const second = await issueCodes(owner);
    expect(second.some((code) => first.includes(code))).toBe(false);
    expect(await storedCodes(owner.authUserId)).toHaveLength(10);

    const refused = await api.post('/me/mfa/recovery', { code: first[0] }, { as: aal1(owner) });
    expect(errorCode(refused)).toBe('VALIDATION_FAILED');
    const audits = await auditRows('mfa.recovery_codes_generated');
    expect(audits[1]!.previous_value).toEqual({ codes_voided: 10 });
  });

  it('refuses to issue codes at aal1, or with no factor, or to anyone but management', async () => {
    await addFactor(pool, owner.authUserId);
    expect(errorCode(await api.post('/me/mfa/recovery-codes', {}, { as: aal1(owner) }))).toBe(
      'MFA_REQUIRED',
    );
    expect(errorCode(await api.post('/me/mfa/recovery-codes', {}, { as: aal1(secondOwner) }))).toBe(
      'MFA_ENROLLMENT_REQUIRED',
    );
    // A stale aal2 token after the factor is gone: there is nothing to back up.
    expect(errorCode(await api.post('/me/mfa/recovery-codes', {}, { as: aal2(secondOwner) }))).toBe(
      'CONFLICT',
    );
    expect(errorCode(await api.post('/me/mfa/recovery-codes', {}, { as: aal2(office) }))).toBe(
      'ROLE_NOT_PERMITTED',
    );
    expect(await storedCodes(owner.authUserId)).toHaveLength(0);
  });

  it('lets a code, once, take an aal1 owner back in: the factor is removed through the identity port', async () => {
    const factorId = await addFactor(pool, owner.authUserId);
    const codes = await issueCodes(owner);

    // Typed the way a person reads it off paper: lower case, spaces.
    const typed = codes[3]!.toLowerCase().replace(/-/g, ' ');
    const redeemed = await api.post('/me/mfa/recovery', { code: typed }, { as: aal1(owner) });
    expect(redeemed.status).toBe(200);
    expect(expectData<{ recovered: boolean; factors_removed: number }>(redeemed)).toMatchObject({
      recovered: true,
      factors_removed: 1,
    });

    expect(api.identity.factorDeletions).toEqual([{ authUserId: owner.authUserId, factorId }]);
    expect(await factorIdsOf(pool, owner.authUserId)).toEqual([]);
    // The codes belonged to the factor that is gone.
    expect(await storedCodes(owner.authUserId)).toHaveLength(0);

    // The same password-only session now works, and the owner may enrol again.
    expect((await api.get('/sites', { as: aal1(owner) })).status).toBe(200);

    const [audit] = await auditRows('mfa.recovery_code_used');
    expect(audit).toMatchObject({
      entity_id: owner.employeeId,
      actor_employee_id: owner.employeeId,
    });
    expect(audit!.new_value).toEqual({ factors_removed: 1, codes_voided: 10 });
    expect(JSON.stringify(audit)).not.toContain(codes[3]!);

    // Once.
    const again = await api.post('/me/mfa/recovery', { code: codes[3] }, { as: aal1(owner) });
    expect(errorCode(again)).toBe('VALIDATION_FAILED');
  });

  it('asks a required owner to enrol again right after recovering', async () => {
    await addFactor(pool, owner.authUserId);
    const codes = await issueCodes(owner, enforced);
    const redeemed = expectData<{ step: string }>(
      await enforced.post('/me/mfa/recovery', { code: codes[0] }, { as: aal1(owner) }),
    );
    expect(redeemed.step).toBe('enrol');
    expect(errorCode(await enforced.get('/sites', { as: aal1(owner) }))).toBe(
      'MFA_ENROLLMENT_REQUIRED',
    );
  });

  it('spends a code only once even when two requests race with it', async () => {
    await addFactor(pool, owner.authUserId);
    const codes = await issueCodes(owner);
    const [first, second] = await Promise.all([
      api.post('/me/mfa/recovery', { code: codes[0] }, { as: aal1(owner) }),
      api.post('/me/mfa/recovery', { code: codes[0] }, { as: aal1(owner) }),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 422]);
    expect((await auditRows('mfa.recovery_code_used')).length).toBe(1);
  });

  it('refuses a wrong code, audits every refusal, and stops the guessing at the limit', async () => {
    await addFactor(pool, owner.authUserId);
    const codes = await issueCodes(owner);
    const limit = RATE_LIMIT_POLICIES['POST /me/mfa/recovery']!.limit;
    expect(limit).toBeLessThanOrEqual(10);
    // One fixed instant inside one window, so the run cannot straddle two.
    const now = new Date('2026-09-27T10:01:00Z');

    const refusals: string[] = [];
    for (let attempt = 0; attempt < limit; attempt += 1) {
      const guess = attempt === 0 ? 'not-a-code' : `AAAA-BBBB-${String(1000 + attempt)}`;
      const call = await api.post('/me/mfa/recovery', { code: guess }, { as: aal1(owner), now });
      expect(call.status).toBe(422);
      refusals.push(errorCode(call));
    }
    expect(new Set(refusals)).toEqual(new Set(['VALIDATION_FAILED']));

    // Past the limit, even the right code waits: the allowance is spent.
    const blocked = await api.post(
      '/me/mfa/recovery',
      { code: codes[0] },
      { as: aal1(owner), now },
    );
    expect(blocked.status).toBe(429);
    expect(errorCode(blocked)).toBe('RATE_LIMITED');
    expect(blocked.headers?.['Retry-After']).toBeDefined();

    const rejected = await auditRows('mfa.recovery_code_rejected');
    expect(rejected).toHaveLength(limit);
    expect(rejected[0]!.new_value).toEqual({ reason: 'malformed' });
    expect(rejected[1]!.new_value).toEqual({ reason: 'no_match' });
    // Nothing was spent and nothing was removed.
    expect((await storedCodes(owner.authUserId)).every((row) => row.used_at === null)).toBe(true);
    expect(await factorIdsOf(pool, owner.authUserId)).toHaveLength(1);

    // A different owner's allowance is their own.
    await addFactor(pool, secondOwner.authUserId);
    const theirs = await issueCodes(secondOwner);
    expect(
      (await api.post('/me/mfa/recovery', { code: theirs[0] }, { as: aal1(secondOwner), now }))
        .status,
    ).toBe(200);
  });

  it("will not accept one owner's code for another", async () => {
    await addFactor(pool, owner.authUserId);
    await addFactor(pool, secondOwner.authUserId);
    const ownersCodes = await issueCodes(owner);
    const call = await api.post(
      '/me/mfa/recovery',
      { code: ownersCodes[0] },
      { as: aal1(secondOwner) },
    );
    expect(errorCode(call)).toBe('VALIDATION_FAILED');
    expect(await factorIdsOf(pool, owner.authUserId)).toHaveLength(1);
  });

  it('gives the code back when the provider cannot remove the factor', async () => {
    await addFactor(pool, owner.authUserId);
    const codes = await issueCodes(owner);
    api.identity.factorDeletionFailure = new Error('auth server unavailable');

    const failed = await api.post('/me/mfa/recovery', { code: codes[0] }, { as: aal1(owner) });
    expect(failed.status).toBe(502);
    expect(errorCode(failed)).toBe('UPSTREAM_PROVIDER_UNAVAILABLE');
    expect((await storedCodes(owner.authUserId)).every((row) => row.used_at === null)).toBe(true);

    expect(
      (await api.post('/me/mfa/recovery', { code: codes[0] }, { as: aal1(owner) })).status,
    ).toBe(200);
  });

  it('refuses before spending a code where no identity adapter is configured', async () => {
    await addFactor(pool, owner.authUserId);
    const codes = await issueCodes(owner);
    const call = await unconfigured.post(
      '/me/mfa/recovery',
      { code: codes[0] },
      { as: aal1(owner) },
    );
    expect(errorCode(call)).toBe('NOT_CONFIGURED');
    expect((await storedCodes(owner.authUserId)).every((row) => row.used_at === null)).toBe(true);
  });

  it('keeps the table server-only: RLS on, no policy, no client grant', async () => {
    const { rows } = await pool.query<{ rls: boolean; policies: number; grants: number }>(
      `select c.relrowsecurity as rls,
              (select count(*)::int from pg_policies where schemaname = 'public'
                 and tablename = 'mfa_recovery_codes') as policies,
              (select count(*)::int from information_schema.role_table_grants
                where table_schema = 'public' and table_name = 'mfa_recovery_codes'
                  and grantee in ('anon', 'authenticated')) as grants
         from pg_class c where c.oid = 'public.mfa_recovery_codes'::regclass`,
    );
    expect(rows[0]).toEqual({ rls: true, policies: 0, grants: 0 });
  });

  it('refuses a plaintext code at the database, whatever the application does', async () => {
    await expect(
      pool.query(
        `insert into public.mfa_recovery_codes (auth_user_id, code_hash) values ($1, $2)`,
        [owner.authUserId, 'ABCD-EFGH-JKMN'],
      ),
    ).rejects.toThrow(/mfa_recovery_codes_hash_shape/);
  });
});

describe('removing and resetting a factor', () => {
  it('lets an owner at aal2 remove their own factor, audited, through the identity port', async () => {
    const factorId = await addFactor(pool, owner.authUserId);
    await issueCodes(owner);

    expect(errorCode(await api.delete(`/me/mfa/factors/${factorId}`, { as: aal1(owner) }))).toBe(
      'MFA_REQUIRED',
    );
    const removed = await api.delete(`/me/mfa/factors/${factorId}`, { as: aal2(owner) });
    expect(expectData<{ removed: boolean; enrolled: boolean }>(removed)).toMatchObject({
      removed: true,
      enrolled: false,
    });
    expect(api.identity.factorDeletions).toEqual([{ authUserId: owner.authUserId, factorId }]);
    expect(await storedCodes(owner.authUserId)).toHaveLength(0);
    expect((await auditRows('mfa.factor_removed'))[0]!.new_value).toEqual({
      factor_id: factorId,
      codes_voided: 10,
    });
  });

  it("will not remove somebody else's factor", async () => {
    await addFactor(pool, owner.authUserId);
    const theirs = await addFactor(pool, secondOwner.authUserId);
    const call = await api.delete(`/me/mfa/factors/${theirs}`, { as: aal2(owner) });
    expect(errorCode(call)).toBe('NOT_FOUND');
    expect(await factorIdsOf(pool, secondOwner.authUserId)).toEqual([theirs]);
  });

  it('lets a second owner at aal2 reset a locked-out owner, audited', async () => {
    const lockedOutFactor = await addFactor(pool, owner.authUserId);
    await issueCodes(owner);
    await addFactor(pool, secondOwner.authUserId);

    // The reset itself needs the resetting owner's second factor answered.
    expect(
      errorCode(
        await api.post(`/employees/${owner.employeeId}/mfa/reset`, {}, { as: aal1(secondOwner) }),
      ),
    ).toBe('MFA_REQUIRED');
    // And management: the office may not reset anybody.
    expect(
      errorCode(
        await api.post(`/employees/${owner.employeeId}/mfa/reset`, {}, { as: aal1(office) }),
      ),
    ).toBe('ROLE_NOT_PERMITTED');

    const reset = await api.post(
      `/employees/${owner.employeeId}/mfa/reset`,
      {},
      { as: aal2(secondOwner) },
    );
    expect(expectData<{ factors_removed: number }>(reset).factors_removed).toBe(1);
    expect(api.identity.factorDeletions).toEqual([
      { authUserId: owner.authUserId, factorId: lockedOutFactor },
    ]);
    expect(await storedCodes(owner.authUserId)).toHaveLength(0);
    expect((await api.get('/sites', { as: aal1(owner) })).status).toBe(200);

    const [audit] = await auditRows('mfa.reset');
    expect(audit).toMatchObject({
      entity_id: owner.employeeId,
      actor_employee_id: secondOwner.employeeId,
    });
    expect(audit!.new_value).toEqual({ factors_removed: 1, codes_voided: 10 });
  });
});

describe('end to end with supabase-js and the model of Supabase Auth', () => {
  it('enrols, is refused at aal1, answers the code, and is let through at aal2', async () => {
    // The model mirrors factors into this database's auth.mfa_factors, as
    // Supabase Auth keeps them beside the application's tables.
    const sink: FactorSink = {
      save: async (factor) => {
        await pool.query(
          `insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status)
           values ($1, $2, $3, 'totp', $4::auth.factor_status)
           on conflict (id) do update set status = excluded.status, updated_at = now()`,
          [factor.id, factor.userId, factor.friendlyName, factor.status],
        );
      },
      remove: async (id) => {
        await pool.query(`delete from auth.mfa_factors where id = $1`, [id]);
      },
    };
    const auth = new FakeGoTrue({ factorSink: sink });
    // The identity port as the Edge Function's adapter implements it: Supabase
    // Auth Admin with the service role key, here against the model.
    const admin = plainSupabaseClient(auth, FAKE_SERVICE_ROLE_KEY);
    const unused = () => Promise.reject(new Error('not used by this test'));
    const adapter: IdentityPort = {
      inviteUser: unused,
      createUserWithPassword: unused,
      setUserPassword: unused,
      sendPasswordReset: unused,
      setUserDisabled: unused,
      deleteMfaFactor: async (input) => {
        const { error } = await admin.auth.admin.mfa.deleteFactor({
          id: input.factorId,
          userId: input.authUserId,
        });
        if (error !== null) throw new Error(error.message);
      },
    };
    const deployed = createTestApi(pool, {
      mfaRequiredRoles: ['owner_admin'],
      identityAdapter: adapter,
    });
    // Supabase Auth keeps its sessions in this database as well, and the API
    // checks every token's session against auth.sessions (session.ts). So the
    // model's live sessions are copied there before each call, as the
    // revocation suite does.
    const mirrorSessions = async (): Promise<void> => {
      for (const row of auth.sessionRows()) {
        await pool.query(
          `insert into auth.sessions (id, user_id) values ($1, $2) on conflict (id) do nothing`,
          [row.id, row.userId],
        );
      }
    };
    const api = {
      get: async (...args: Parameters<typeof deployed.get>) => {
        await mirrorSessions();
        return deployed.get(...args);
      },
      post: async (...args: Parameters<typeof deployed.post>) => {
        await mirrorSessions();
        return deployed.post(...args);
      },
    };
    const email = 'owner@argaman.test';
    auth.registerUser({ id: owner.authUserId, email }, 'a long owner password');

    const web = plainSupabaseClient(auth);
    const signIn = await web.auth.signInWithPassword({ email, password: 'a long owner password' });
    const passwordOnly = signIn.data.session!.access_token;

    // Enrolment: an unverified factor does not yet change anything.
    const enrolled = await web.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'ארגמן' });
    const factorId = enrolled.data!.id;
    const secret = (enrolled.data as { totp: { secret: string } }).totp.secret;
    expect((await api.get('/sites', { as: passwordOnly })).status).toBe(403);
    expect(errorCode(await api.get('/sites', { as: passwordOnly }))).toBe(
      'MFA_ENROLLMENT_REQUIRED',
    );

    const verified = await web.auth.mfa.challengeAndVerify({ factorId, code: totp(secret) });
    expect(verified.error).toBeNull();
    const secondLevel = verified.data!.access_token;

    // The old password-only token is now held to the factor; the new one is through.
    expect(errorCode(await api.get('/sites', { as: passwordOnly }))).toBe('MFA_REQUIRED');
    expect((await api.get('/sites', { as: secondLevel })).status).toBe(200);
    const codes = expectData<{ codes: string[] }>(
      await api.post('/me/mfa/recovery-codes', {}, { as: secondLevel }),
    ).codes;

    // Next morning on the phone: password, then the code.
    const phone = plainSupabaseClient(auth);
    const morning = await phone.auth.signInWithPassword({
      email,
      password: 'a long owner password',
    });
    const morningToken = morning.data.session!.access_token;
    expect(errorCode(await api.get('/business-summary', { as: morningToken }))).toBe(
      'MFA_REQUIRED',
    );
    const level = await phone.auth.mfa.getAuthenticatorAssuranceLevel();
    expect(level.data).toMatchObject({ currentLevel: 'aal1', nextLevel: 'aal2' });
    const answered = await phone.auth.mfa.challengeAndVerify({ factorId, code: totp(secret) });
    expect((await api.get('/business-summary', { as: answered.data!.access_token })).status).toBe(
      200,
    );

    // The phone is lost: a recovery code from an aal1 session removes the factor
    // in the auth server and in the table the gate reads.
    const lost = await plainSupabaseClient(auth).auth.signInWithPassword({
      email,
      password: 'a long owner password',
    });
    const recovered = await api.post(
      '/me/mfa/recovery',
      { code: codes[0] },
      { as: lost.data.session!.access_token },
    );
    expect(recovered.status).toBe(200);
    expect(auth.factorsOf(owner.authUserId)).toEqual([]);
    expect(await factorIdsOf(pool, owner.authUserId)).toEqual([]);
    const fresh = plainSupabaseClient(auth);
    await fresh.auth.signInWithPassword({ email, password: 'a long owner password' });
    expect((await fresh.auth.mfa.getAuthenticatorAssuranceLevel()).data).toMatchObject({
      currentLevel: 'aal1',
      nextLevel: 'aal1',
    });
  });
});
