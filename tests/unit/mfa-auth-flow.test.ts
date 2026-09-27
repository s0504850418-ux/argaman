import { describe, expect, it } from 'vitest';

import { assuranceFromAccessToken } from '@argaman/server-core';
import type { IdentityPort } from '@argaman/server-core';

import { FAKE_SERVICE_ROLE_KEY, FakeGoTrue, plainSupabaseClient } from '../helpers/fake-gotrue.ts';
import type { FactorSink, FakeFactor } from '../helpers/fake-gotrue.ts';
import { totp } from '../helpers/totp.ts';

/**
 * What the Edge Function's identity adapter does to remove a factor
 * (supabase/functions/api/identity.ts, `deleteMfaFactor`): Supabase Auth
 * Admin's `mfa.deleteFactor` on the service-role client, and an error turned
 * into a thrown one. That file resolves `@argaman/server-core` through Deno's
 * import map, which this suite's TypeScript cannot follow, so the call is made
 * here the way it makes it. The file itself is not type-checked by Node.
 */
function supabaseIdentity(options: {
  admin: ReturnType<typeof plainSupabaseClient>;
}): Pick<IdentityPort, 'deleteMfaFactor'> {
  return {
    deleteMfaFactor: async (input) => {
      const { error } = await options.admin.auth.admin.mfa.deleteFactor({
        id: input.factorId,
        userId: input.authUserId,
      });
      if (error !== null) {
        throw new Error(`could not remove a second factor: ${error.message}`);
      }
    },
  };
}

/**
 * The second factor as supabase-js drives it (Doc 2 §19.2), against the model
 * of Supabase Auth the suite keeps (tests/helpers/fake-gotrue.ts).
 *
 * Two things are proven here. That the model answers the MFA endpoints the
 * way Supabase documents them — so what the integration suite concludes from
 * it is about our code, not about a fake that agrees with itself. And that the
 * Admin API call the Edge Function's identity adapter makes removes a factor
 * with the service role key, and only with it.
 *
 * What the model cannot prove is that the hosted Supabase Auth behaves the
 * same; that is a Staging check (TESTING_STATUS.md, "MFA").
 */

const OWNER = { id: '6f9d3a4e-1c2b-4d5e-8f70-112233445566', email: 'owner@example.test' };
const PASSWORD = 'correct horse battery';

function claimsOf(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >;
}

/** Signs in, enrols and verifies a factor; returns the secret the phone now holds. */
async function enrolledOwner(server: FakeGoTrue) {
  server.registerUser(OWNER, PASSWORD);
  const client = plainSupabaseClient(server);
  const signIn = await client.auth.signInWithPassword({ email: OWNER.email, password: PASSWORD });
  expect(signIn.error).toBeNull();

  const enrolled = await client.auth.mfa.enroll({
    factorType: 'totp',
    friendlyName: 'ארגמן',
    issuer: 'Argaman',
  });
  expect(enrolled.error).toBeNull();
  const { id: factorId, totp: secretInfo } = enrolled.data as {
    id: string;
    totp: { secret: string; qr_code: string; uri: string };
  };
  const verified = await client.auth.mfa.challengeAndVerify({
    factorId,
    code: totp(secretInfo.secret),
  });
  expect(verified.error).toBeNull();
  return {
    client,
    factorId,
    secret: secretInfo.secret,
    qr: secretInfo.qr_code,
    uri: secretInfo.uri,
  };
}

describe('enrolling and answering a TOTP factor', () => {
  it('starts a password session at aal1 with nothing more to reach', async () => {
    const server = new FakeGoTrue();
    server.registerUser(OWNER, PASSWORD);
    const client = plainSupabaseClient(server);
    const { data } = await client.auth.signInWithPassword({
      email: OWNER.email,
      password: PASSWORD,
    });

    expect(assuranceFromAccessToken(data.session!.access_token)).toBe('aal1');
    const level = await client.auth.mfa.getAuthenticatorAssuranceLevel();
    expect(level.data).toMatchObject({ currentLevel: 'aal1', nextLevel: 'aal1' });
  });

  it('hands out the secret, the otpauth URI and a QR code once, and raises the session to aal2 on a right code', async () => {
    const server = new FakeGoTrue();
    const { client, secret, qr, uri } = await enrolledOwner(server);

    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(qr.startsWith('data:image/svg+xml')).toBe(true);
    expect(uri).toContain(`secret=${secret}`);
    expect(uri).toContain('issuer=Argaman');

    const { data } = await client.auth.getSession();
    const claims = claimsOf(data.session!.access_token);
    expect(claims['aal']).toBe('aal2');
    expect(claims['amr']).toEqual(
      expect.arrayContaining([expect.objectContaining({ method: 'totp' })]),
    );
    expect(assuranceFromAccessToken(data.session!.access_token)).toBe('aal2');

    const level = await client.auth.mfa.getAuthenticatorAssuranceLevel();
    expect(level.data).toMatchObject({ currentLevel: 'aal2', nextLevel: 'aal2' });
  });

  it('keeps aal2 across a refresh', async () => {
    const server = new FakeGoTrue();
    const { client } = await enrolledOwner(server);
    const refreshed = await client.auth.refreshSession();
    expect(refreshed.error).toBeNull();
    expect(assuranceFromAccessToken(refreshed.data.session!.access_token)).toBe('aal2');
  });

  it('refuses a wrong code, and a challenge used twice', async () => {
    const server = new FakeGoTrue();
    server.registerUser(OWNER, PASSWORD);
    const client = plainSupabaseClient(server);
    await client.auth.signInWithPassword({ email: OWNER.email, password: PASSWORD });
    const enrolled = await client.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'ארגמן' });
    const factorId = enrolled.data!.id;
    const secret = (enrolled.data as { totp: { secret: string } }).totp.secret;

    const wrong = String((Number(totp(secret)) + 1) % 1_000_000).padStart(6, '0');
    const refused = await client.auth.mfa.challengeAndVerify({ factorId, code: wrong });
    expect(refused.error?.code).toBe('mfa_verification_failed');

    const challenge = await client.auth.mfa.challenge({ factorId });
    const first = await client.auth.mfa.verify({
      factorId,
      challengeId: challenge.data!.id,
      code: totp(secret),
    });
    expect(first.error).toBeNull();
    const again = await client.auth.mfa.verify({
      factorId,
      challengeId: challenge.data!.id,
      code: totp(secret),
    });
    expect(again.error?.code).toBe('mfa_challenge_expired');
  });

  it('starts the next password sign-in at aal1 with aal2 as the next level', async () => {
    const server = new FakeGoTrue();
    const { secret, factorId } = await enrolledOwner(server);

    const phone = plainSupabaseClient(server);
    const signIn = await phone.auth.signInWithPassword({ email: OWNER.email, password: PASSWORD });
    expect(assuranceFromAccessToken(signIn.data.session!.access_token)).toBe('aal1');
    const level = await phone.auth.mfa.getAuthenticatorAssuranceLevel();
    expect(level.data).toMatchObject({ currentLevel: 'aal1', nextLevel: 'aal2' });

    const factors = await phone.auth.mfa.listFactors();
    expect(factors.data?.totp.map((factor) => factor.id)).toEqual([factorId]);

    // A verified factor cannot be removed from a session that has not answered it.
    const removal = await phone.auth.mfa.unenroll({ factorId });
    expect(removal.error?.code).toBe('insufficient_aal');

    const answered = await phone.auth.mfa.challengeAndVerify({ factorId, code: totp(secret) });
    expect(answered.error).toBeNull();
    expect(assuranceFromAccessToken(answered.data!.access_token)).toBe('aal2');
  });
});

describe('removing a factor through Supabase Auth Admin, the call the Edge Function makes', () => {
  it('deletes the factor with the service role key, and the account is back to one level', async () => {
    const server = new FakeGoTrue();
    const { factorId } = await enrolledOwner(server);

    const identity = supabaseIdentity({
      admin: plainSupabaseClient(server, FAKE_SERVICE_ROLE_KEY),
    });
    await identity.deleteMfaFactor({ authUserId: OWNER.id, factorId });

    expect(server.factorsOf(OWNER.id)).toEqual([]);
    const phone = plainSupabaseClient(server);
    await phone.auth.signInWithPassword({ email: OWNER.email, password: PASSWORD });
    const level = await phone.auth.mfa.getAuthenticatorAssuranceLevel();
    expect(level.data).toMatchObject({ currentLevel: 'aal1', nextLevel: 'aal1' });

    // Removing it twice is an error the caller hears about, not a silent success.
    await expect(identity.deleteMfaFactor({ authUserId: OWNER.id, factorId })).rejects.toThrow(
      /could not remove a second factor/,
    );
  });

  it('is refused with anything but the service role key', async () => {
    const server = new FakeGoTrue();
    const { factorId } = await enrolledOwner(server);
    const notAdmin = supabaseIdentity({ admin: plainSupabaseClient(server) });

    await expect(notAdmin.deleteMfaFactor({ authUserId: OWNER.id, factorId })).rejects.toThrow();
    expect(server.factorsOf(OWNER.id)).toHaveLength(1);
  });
});

describe('mirroring factors the way Supabase keeps them beside the application', () => {
  it('reports every change, and never the secret', async () => {
    const saved: Omit<FakeFactor, 'secret'>[] = [];
    const removed: string[] = [];
    const sink: FactorSink = {
      save: (factor) => {
        saved.push({ ...factor });
        return Promise.resolve();
      },
      remove: (id) => {
        removed.push(id);
        return Promise.resolve();
      },
    };
    const server = new FakeGoTrue({ factorSink: sink });
    const { factorId, secret } = await enrolledOwner(server);

    expect(saved.map((factor) => factor.status)).toEqual(['unverified', 'verified']);
    expect(JSON.stringify(saved)).not.toContain(secret);

    await supabaseIdentity({
      admin: plainSupabaseClient(server, FAKE_SERVICE_ROLE_KEY),
    }).deleteMfaFactor({ authUserId: OWNER.id, factorId });
    expect(removed).toEqual([factorId]);
  });
});
