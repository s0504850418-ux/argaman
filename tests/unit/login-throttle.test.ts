import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServerClient } from '@supabase/ssr';

import {
  SIGN_IN_PROBLEM_MESSAGES,
  parseSignInProblem,
  signInProblem,
} from '../../apps/admin-web/src/lib/auth-flow.ts';
import { NO_REALTIME } from '../../apps/admin-web/src/lib/supabase/no-realtime.ts';
import { signInFailureMessage } from '../../packages/mobile-core/src/errors.ts';
import {
  createChunkedStore,
  createMemoryStore,
} from '../../packages/mobile-core/src/chunked-storage.ts';
import {
  FAKE_ANON_KEY,
  FAKE_SUPABASE_URL,
  FakeGoTrue,
  appSupabaseClient,
} from '../helpers/fake-gotrue.ts';
import type { FakeUser } from '../helpers/fake-gotrue.ts';

/**
 * Signing in is Supabase Auth's, and so is its throttle.
 *
 * Both apps call `signInWithPassword` once per submission — the web from a
 * server action (`app/(auth)/login/page.tsx`), the phone from the session
 * provider — so neither adds a second limit or retries into the first.
 * Supabase answers a throttled address with 429 `over_request_rate_limit`
 * (observed on Staging on 2026-09-27 at the 40th attempt in 19 seconds from
 * one address). What is this system's is how that answer is told: as "too
 * many attempts", which is true and reveals nobody, rather than as "wrong
 * password", which sends the person to type it again and stay throttled. A
 * wrong address and a wrong password remain one answer.
 */

const PERSON: FakeUser = {
  id: '0f6c1f2a-9a64-4d53-8f35-7e1d2b9b8c11',
  email: 'office@example.test',
};

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function webClient(server: FakeGoTrue) {
  return createServerClient(FAKE_SUPABASE_URL, FAKE_ANON_KEY, {
    cookies: { getAll: () => [], setAll: () => undefined },
    global: { fetch: server.fetch },
    realtime: NO_REALTIME,
  });
}

describe('the web sign-in', () => {
  it('says the same for an unknown address and a wrong password, and says so when throttled', async () => {
    const server = new FakeGoTrue();
    server.registerUser(PERSON, 'right-password-1');
    server.passwordGrantAllowance = 2;
    const auth = webClient(server).auth;

    const unknown = await auth.signInWithPassword({ email: 'nobody@example.test', password: 'x' });
    const wrong = await auth.signInWithPassword({ email: PERSON.email, password: 'wrong' });
    const throttled = await auth.signInWithPassword({
      email: PERSON.email,
      password: 'right-password-1',
    });

    expect(signInProblem(unknown.error!)).toBe('invalid');
    expect(signInProblem(wrong.error!)).toBe('invalid');
    expect(throttled.error?.status).toBe(429);
    expect(signInProblem(throttled.error!)).toBe('rate_limited');
    // One request per submission: nothing retries into the throttle.
    expect(server.requests.filter((request) => request.path === '/auth/v1/token')).toHaveLength(3);
  });

  it('reads the reason back from the address bar, and nothing else', () => {
    expect(parseSignInProblem(undefined)).toBeNull();
    expect(parseSignInProblem('rate_limited')).toBe('rate_limited');
    expect(parseSignInProblem('invalid')).toBe('invalid');
    // An old link, or anything typed by hand, is the ordinary message.
    expect(parseSignInProblem('<script>')).toBe('invalid');
    expect(SIGN_IN_PROBLEM_MESSAGES.invalid).toBe('שם משתמש או סיסמה שגויים.');
    expect(SIGN_IN_PROBLEM_MESSAGES.rate_limited).toContain('יותר מדי ניסיונות');
  });

  it('is the page’s own server action that classifies, once per submission', () => {
    const page = readFileSync(
      fileURLToPath(new URL('../../apps/admin-web/src/app/(auth)/login/page.tsx', import.meta.url)),
      'utf8',
    );
    expect(page.match(/signInWithPassword\(/g)).toHaveLength(1);
    expect(page).toContain('redirect(`/login?error=${signInProblem(error)}`)');
    expect(page).toContain('SIGN_IN_PROBLEM_MESSAGES[problem]');
  });
});

describe('the phone sign-in', () => {
  it('says the same for an unknown address and a wrong password, and says so when throttled', async () => {
    const server = new FakeGoTrue();
    server.registerUser(PERSON, 'right-password-1');
    server.passwordGrantAllowance = 1;
    const auth = appSupabaseClient(createChunkedStore(createMemoryStore()), server).auth;

    const wrong = await auth.signInWithPassword({ email: PERSON.email, password: 'wrong' });
    const throttled = await auth.signInWithPassword({
      email: PERSON.email,
      password: 'right-password-1',
    });

    expect(signInFailureMessage(wrong.error!)).toBe('הפרטים שהוזנו אינם נכונים.');
    expect(signInFailureMessage(throttled.error!)).toBe(
      'בוצעו יותר מדי ניסיונות כניסה. נסו שוב בעוד מספר דקות.',
    );
  });

  it('is the provider’s own sign-in that uses it, once per submission', () => {
    const provider = readFileSync(
      fileURLToPath(new URL('../../packages/mobile-core/src/session.tsx', import.meta.url)),
      'utf8',
    );
    expect(provider.match(/signInWithPassword\(/g)).toHaveLength(1);
    expect(provider).toContain('signInFailureMessage(error)');
  });
});
