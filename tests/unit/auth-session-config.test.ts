import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * The session and sign-in settings, pinned.
 *
 * `supabase/config.toml` configures the local stack; the hosted projects are
 * set by hand in the dashboard to the same values (STAGING_RUNBOOK.md step 3a).
 * A change to any value below is a security decision, so it has to be made
 * here, on purpose, with the reason next to it.
 *
 * What was verified on Staging on 2026-09-27 without credentials: GoTrue
 * v2.197.0 (`/auth/v1/health`), tokens signed ES256 (`/auth/v1/.well-known/
 * jwks.json`), sign-up disabled and e-mail the only provider
 * (`/auth/v1/settings`), and the token endpoint throttling one address at the
 * 40th password attempt in 19 seconds — a bucket of 30 refilled at 150 per 5
 * minutes, which is `token_refresh = 150` below. The access-token lifetime,
 * rotation, reuse interval and session limits are not readable without the
 * Management API; the runbook row is what the owner set.
 */

function config(): string {
  return readFileSync(
    fileURLToPath(new URL('../../supabase/config.toml', import.meta.url)),
    'utf8',
  );
}

/** The `key = value` lines of one `[section]`, exactly that section. */
function section(name: string): Map<string, string> {
  const values = new Map<string, string>();
  let current: string | null = null;
  for (const raw of config().split('\n')) {
    const line = raw.trim();
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header !== null) {
      current = header[1]!;
      continue;
    }
    if (current !== name || line.startsWith('#') || line === '') continue;
    const pair = /^([a-z_]+)\s*=\s*(.+)$/.exec(line);
    if (pair !== null) values.set(pair[1]!, pair[2]!.trim());
  }
  return values;
}

function sections(): string[] {
  return [...config().matchAll(/^\[([^\]]+)\]$/gm)].map((match) => match[1]!);
}

describe('the access token and the refresh token', () => {
  const auth = section('auth');

  it('lives 1800 seconds — the longest a revoked device could act anywhere the session is not checked', () => {
    // The API checks the session on every request (server-core/src/session.ts),
    // so this bounds what a stolen token can do *elsewhere*: PostgREST reads
    // and Storage, which verify the signature only.
    expect(auth.get('jwt_expiry')).toBe('1800');
  });

  it('rotates the refresh token, and tolerates a reuse for ten seconds only', () => {
    // Rotation: a refresh token works once, so a copied one is detected the
    // moment both copies are used. Ten seconds covers two tabs refreshing at
    // the same moment and nothing more.
    expect(auth.get('enable_refresh_token_rotation')).toBe('true');
    expect(auth.get('refresh_token_reuse_interval')).toBe('10');
  });

  it('lets nobody create an account, anonymously or otherwise', () => {
    expect(auth.get('enable_signup')).toBe('false');
    expect(auth.get('enable_anonymous_sign_ins')).toBe('false');
    expect(section('auth.email').get('enable_signup')).toBe('false');
    expect(auth.get('minimum_password_length')).toBe('8');
  });

  it('asks a session older than a day to re-authenticate before changing the password', () => {
    // GoTrue v2.197.0 `UserUpdate`: `UpdatePasswordRequireReauthentication`
    // demands a nonce when the session is more than 24 hours old. A recovery
    // link's session is minutes old, so the reset flow is unaffected.
    expect(section('auth.email').get('secure_password_change')).toBe('true');
  });

  it('sets no session time-box or inactivity timeout, deliberately', () => {
    // DECISIONS.md §22: a technician signs in once and the phone recognises
    // them afterwards, offline included; a time-box would sign a field
    // technician out mid-shift in a basement. Ending a session is done by
    // sign-out, "every device", a password change or a disablement — each of
    // which the API honours on the next request.
    expect(sections()).not.toContain('auth.sessions');
  });
});

describe('Supabase Auth’s own throttle on the sign-in endpoints', () => {
  const limits = section('auth.rate_limit');

  it('is the baseline PRE_IMPLEMENTATION_CHECKLIST.md §8 names, at these values', () => {
    expect(Object.fromEntries(limits)).toEqual({
      email_sent: '10',
      sms_sent: '10',
      anonymous_users: '0',
      // Per address per 5 minutes on /auth/v1/token — every password sign-in
      // and every refresh (GoTrue v2.197.0 `Token`: one limiter for both).
      token_refresh: '150',
      // Per address per 5 minutes on /signup, /recover, /otp, /magiclink and
      // PUT /user (a password change).
      sign_in_sign_ups: '30',
      // Per address per 5 minutes on /verify — an e-mailed link.
      token_verifications: '30',
    });
  });
});
