import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import type { AuthChangeEvent } from '@supabase/supabase-js';

import type { CurrentActor } from '@argaman/api-client';
import { assuranceFromAccessToken } from '@argaman/server-core';

import { authEventEffect } from '../../packages/mobile-core/src/auth-restore.ts';
import {
  createChunkedStore,
  createMemoryStore,
} from '../../packages/mobile-core/src/chunked-storage.ts';
import {
  PHONE_MFA_MESSAGES,
  answerPhoneTotp,
  mfaStepOf,
  normalizePhoneTotpCode,
} from '../../packages/mobile-core/src/mfa.ts';
import { FakeGoTrue, appSupabaseClient, plainSupabaseClient } from '../helpers/fake-gotrue.ts';
import { totp } from '../helpers/totp.ts';

/**
 * The second factor on the phone (Doc 2 §19.2): the owner signs in with the
 * password, the server says the account has a factor to answer, and the
 * installed app's own Supabase client answers it — the real supabase-js, with
 * the app's auth options and storage, against the suite's model of Supabase
 * Auth. Enrolment is on the web; the phone says so.
 */

const OWNER = { id: '3c2b1a09-8f7e-4d6c-9b5a-0123456789ab', email: 'owner@example.test' };
const PASSWORD = 'correct horse battery';

function owner(step: 'none' | 'challenge' | 'enrol' | undefined): CurrentActor {
  return {
    actor_type: 'employee',
    id: 'e1',
    full_name: 'בעלים',
    role: 'owner_admin',
    all_sites: true,
    site_ids: [],
    customer_id: null,
    customer_name: null,
    ...(step === undefined ? {} : { mfa: { applies: true, step } }),
  };
}

/** An owner whose factor was set up on the web; returns the secret the phone's app holds. */
async function enrolledOnTheWeb(server: FakeGoTrue): Promise<string> {
  server.registerUser(OWNER, PASSWORD);
  const web = plainSupabaseClient(server);
  await web.auth.signInWithPassword({ email: OWNER.email, password: PASSWORD });
  const enrolled = await web.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'ארגמן' });
  const secret = (enrolled.data as { totp: { secret: string } }).totp.secret;
  await web.auth.mfa.challengeAndVerify({ factorId: enrolled.data!.id, code: totp(secret) });
  return secret;
}

describe('what the server says the phone must do', () => {
  it('reads the step from GET /me, and nothing from an older server', () => {
    expect(mfaStepOf(owner('challenge'))).toBe('challenge');
    expect(mfaStepOf(owner('enrol'))).toBe('enrol');
    expect(mfaStepOf(owner('none'))).toBe('none');
    expect(mfaStepOf(owner(undefined))).toBe('none');
    expect(mfaStepOf(null)).toBe('none');
  });
});

describe('answering the factor from the installed app', () => {
  it('raises the stored session to aal2, and the provider adopts it', async () => {
    const server = new FakeGoTrue();
    const secret = await enrolledOnTheWeb(server);

    const phone = appSupabaseClient(createChunkedStore(createMemoryStore()), server);
    const events: { event: AuthChangeEvent; aal: string | null }[] = [];
    phone.auth.onAuthStateChange((event, session) => {
      events.push({
        event,
        aal: session === null ? null : assuranceFromAccessToken(session.access_token),
      });
    });
    await phone.auth.signInWithPassword({ email: OWNER.email, password: PASSWORD });

    const wrong = String((Number(totp(secret)) + 1) % 1_000_000).padStart(6, '0');
    expect(await answerPhoneTotp(phone.auth, wrong)).toEqual({
      ok: false,
      problem: 'invalid_code',
    });
    expect(await answerPhoneTotp(phone.auth, totp(secret))).toEqual({ ok: true });

    const { data } = await phone.auth.getSession();
    expect(assuranceFromAccessToken(data.session!.access_token)).toBe('aal2');

    // The event the session provider listens to, carrying the new session:
    // `authEventEffect` adopts it, and the provider asks the server again.
    const verified = events.find((entry) => entry.event === 'MFA_CHALLENGE_VERIFIED');
    expect(verified?.aal).toBe('aal2');
    expect(authEventEffect('MFA_CHALLENGE_VERIFIED', data.session)).toBe('adopt');
  });

  it('says so when the network is gone rather than calling the code wrong', async () => {
    const server = new FakeGoTrue();
    const secret = await enrolledOnTheWeb(server);
    const phone = appSupabaseClient(createChunkedStore(createMemoryStore()), server);
    await phone.auth.signInWithPassword({ email: OWNER.email, password: PASSWORD });

    server.online = false;
    const outcome = await answerPhoneTotp(phone.auth, totp(secret));
    expect(outcome.ok).toBe(false);
    expect(outcome).not.toEqual({ ok: false, problem: 'invalid_code' });
  });

  it('reads six digits and nothing else as a code', () => {
    expect(normalizePhoneTotpCode('123 456')).toBe('123456');
    expect(normalizePhoneTotpCode('12345')).toBeNull();
    for (const message of Object.values(PHONE_MFA_MESSAGES)) expect(message).toMatch(/[א-ת]/);
  });
});

describe('the screens are wired to it', () => {
  const source = (path: string) =>
    readFileSync(fileURLToPath(new URL(`../../apps/mobile-app/${path}`, import.meta.url)), 'utf8');

  it('sends a session with a factor to answer to the code screen before any surface', () => {
    const landing = source('app/index.tsx');
    expect(landing).toContain('if (step === \'challenge\') return <Redirect href="/mfa" />;');
    expect(landing.indexOf('mfaStepOf(actor)')).toBeLessThan(landing.indexOf('surfaceFor(actor)'));
    expect(source('app/_layout.tsx')).toContain('<Stack.Screen name="mfa"');
  });

  it('keeps every surface closed until the step is done', () => {
    expect(source('src/components/surface-gate.tsx')).toContain("mfaStepOf(actor) !== 'none'");
  });

  it('does not register for push while the server would refuse it', () => {
    expect(source('src/lib/push.ts')).toContain("if (mfaStep !== 'none') return;");
  });
});
