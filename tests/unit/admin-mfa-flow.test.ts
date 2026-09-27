import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  MFA_CHALLENGE_PATH,
  MFA_CODES_PATH,
  MFA_PROBLEMS,
  MFA_PROBLEM_MESSAGES,
  MFA_SETUP_PATH,
  answerTotp,
  confirmEnrolment,
  destinationAfterPassword,
  groupSecret,
  mfaDetourFor,
  normalizeTotpCode,
  parseRecoveryCodes,
  recoveryCodesCookieOptions,
  serializeRecoveryCodes,
  startEnrolment,
} from '../../apps/admin-web/src/lib/mfa-flow.ts';
import { isPublicPath } from '../../apps/admin-web/src/lib/auth-flow.ts';
import { FakeGoTrue, plainSupabaseClient } from '../helpers/fake-gotrue.ts';
import { totp } from '../helpers/totp.ts';

/**
 * The web's second-factor steps (Doc 2 §19.2), driven with the real
 * supabase-js against the suite's model of Supabase Auth — the same calls the
 * sign-in, challenge and setup pages make from the server.
 */

const OWNER = { id: '0b8f1e8a-6f0e-4b4f-9d55-6c1a2b3c4d5e', email: 'owner@example.test' };
const PASSWORD = 'correct horse battery';

async function signedIn(server: FakeGoTrue) {
  server.registerUser(OWNER, PASSWORD);
  const client = plainSupabaseClient(server);
  await client.auth.signInWithPassword({ email: OWNER.email, password: PASSWORD });
  return client;
}

describe('where a person goes', () => {
  it('asks for the code after the password only when a factor waits', () => {
    expect(destinationAfterPassword({ currentLevel: 'aal1', nextLevel: 'aal2' })).toBe(
      MFA_CHALLENGE_PATH,
    );
    expect(destinationAfterPassword({ currentLevel: 'aal1', nextLevel: 'aal1' })).toBe('/');
    expect(destinationAfterPassword({ currentLevel: 'aal2', nextLevel: 'aal2' })).toBe('/');
    expect(destinationAfterPassword(null)).toBe('/');
  });

  it('sends the staff shell to the code or to enrolment as the API says', () => {
    expect(mfaDetourFor('challenge')).toBe(MFA_CHALLENGE_PATH);
    expect(mfaDetourFor('enrol')).toBe(MFA_SETUP_PATH);
    expect(mfaDetourFor('none')).toBeNull();
    expect(mfaDetourFor(undefined)).toBeNull();
  });

  it('keeps every second-factor page behind a session', () => {
    for (const path of ['/auth/mfa', '/auth/mfa/recovery', '/auth/mfa/setup', MFA_CODES_PATH]) {
      expect(isPublicPath(path), path).toBe(false);
    }
  });
});

describe('enrolling and answering, against the model of Supabase Auth', () => {
  it('enrols, confirms with the first code, and the session reaches aal2', async () => {
    const server = new FakeGoTrue();
    const client = await signedIn(server);

    const pending = await startEnrolment(client.auth);
    expect(pending).not.toBeNull();
    expect(pending!.qrCode.startsWith('data:image/svg+xml')).toBe(true);
    expect(pending!.uri).toContain(pending!.secret);

    const wrong = await confirmEnrolment(client.auth, pending!.factorId, '12345');
    expect(wrong).toEqual({ ok: false, problem: 'invalid_code' });

    expect(await confirmEnrolment(client.auth, pending!.factorId, totp(pending!.secret))).toEqual({
      ok: true,
    });
    const { data } = await client.auth.mfa.getAuthenticatorAssuranceLevel();
    expect(data).toMatchObject({ currentLevel: 'aal2', nextLevel: 'aal2' });
  });

  it('discards an unconfirmed factor when setup starts again', async () => {
    const server = new FakeGoTrue();
    const client = await signedIn(server);
    const first = await startEnrolment(client.auth);
    const second = await startEnrolment(client.auth);

    expect(second!.factorId).not.toBe(first!.factorId);
    expect(server.factorsOf(OWNER.id).map((factor) => factor.id)).toEqual([second!.factorId]);
  });

  it('answers the next sign-in’s challenge, and says which way a wrong code was wrong', async () => {
    const server = new FakeGoTrue();
    const setup = await signedIn(server);
    const pending = await startEnrolment(setup.auth);
    await confirmEnrolment(setup.auth, pending!.factorId, totp(pending!.secret));

    const next = plainSupabaseClient(server);
    await next.auth.signInWithPassword({ email: OWNER.email, password: PASSWORD });
    const levels = (await next.auth.mfa.getAuthenticatorAssuranceLevel()).data;
    expect(destinationAfterPassword(levels)).toBe(MFA_CHALLENGE_PATH);

    const code = totp(pending!.secret);
    const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, '0');
    expect(await answerTotp(next.auth, wrong)).toEqual({ ok: false, problem: 'invalid_code' });
    expect(await answerTotp(next.auth, 'abc')).toEqual({ ok: false, problem: 'invalid_code' });
    // Typed with a space in the middle, as the app shows it.
    expect(await answerTotp(next.auth, `${code.slice(0, 3)} ${code.slice(3)}`)).toEqual({
      ok: true,
    });
    expect((await next.auth.mfa.getAuthenticatorAssuranceLevel()).data).toMatchObject({
      currentLevel: 'aal2',
    });
  });

  it('has nothing to answer for an account with no factor', async () => {
    const server = new FakeGoTrue();
    const client = await signedIn(server);
    expect(await answerTotp(client.auth, '123456')).toEqual({ ok: false, problem: 'no_factor' });
  });
});

describe('the recovery codes, on their way to the one page that shows them', () => {
  const CODES = ['ABCD-EFGH-JKMN', '0123-4567-89AB'];

  it('round-trips through the cookie, and refuses anything else in it', () => {
    expect(parseRecoveryCodes(serializeRecoveryCodes(CODES))).toEqual(CODES);
    expect(parseRecoveryCodes(undefined)).toEqual([]);
    expect(parseRecoveryCodes('ABCD-EFGH-JKMN.<script>')).toEqual([]);
    expect(serializeRecoveryCodes(['not a code', ...CODES])).toBe(CODES.join('.'));
  });

  it('is httpOnly, strict, scoped to that page, and short-lived', () => {
    expect(recoveryCodesCookieOptions(true)).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      path: MFA_CODES_PATH,
      maxAge: 300,
    });
  });
});

describe('small pieces', () => {
  it('reads six digits and nothing else as a code', () => {
    expect(normalizeTotpCode(' 123 456 ')).toBe('123456');
    expect(normalizeTotpCode('123-456')).toBe('123456');
    expect(normalizeTotpCode('12345')).toBeNull();
    expect(normalizeTotpCode('1234567')).toBeNull();
  });

  it('groups a secret for typing', () => {
    expect(groupSecret('ABCDEFGHIJKL')).toBe('ABCD EFGH IJKL');
  });

  it('words every problem in Hebrew', () => {
    for (const problem of MFA_PROBLEMS) expect(MFA_PROBLEM_MESSAGES[problem]).toMatch(/[א-ת]/);
  });
});

describe('the screens are wired to it', () => {
  const read = (path: string) =>
    readFileSync(
      fileURLToPath(new URL(`../../apps/admin-web/src/${path}`, import.meta.url)),
      'utf8',
    );

  it('asks for the code after the password', () => {
    expect(read('app/(auth)/login/page.tsx')).toContain('destinationAfterPassword(');
  });

  it('holds the staff shell at the second factor', () => {
    expect(read('app/(app)/layout.tsx')).toContain('mfaDetourFor(employee?.mfa?.step)');
  });

  it('has no client component anywhere in the flow', () => {
    for (const page of [
      'app/(auth)/auth/mfa/page.tsx',
      'app/(auth)/auth/mfa/recovery/page.tsx',
      'app/(auth)/auth/mfa/setup/page.tsx',
      'app/(auth)/auth/mfa/codes/page.tsx',
      'app/(app)/settings/security/page.tsx',
    ]) {
      expect(read(page), page).not.toContain("'use client'");
    }
  });
});
