import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createServerClient } from '@supabase/ssr';

import { handleAuthConfirm } from '../../apps/admin-web/src/lib/auth-confirm.ts';
import {
  AUTH_FAILURE_MESSAGES,
  PASSWORD_PROBLEM_MESSAGES,
  RESET_REQUESTED_MESSAGE,
  checkNewPassword,
  completeAuthLink,
  isPublicPath,
  parseAuthFailure,
  readAuthLink,
  requestOrigin,
  requestPasswordReset,
  setNewPassword,
} from '../../apps/admin-web/src/lib/auth-flow.ts';
import { NO_REALTIME } from '../../apps/admin-web/src/lib/supabase/no-realtime.ts';
import { FAKE_ANON_KEY, FAKE_SUPABASE_URL, FakeGoTrue } from '../helpers/fake-gotrue.ts';
import type { FakeUser } from '../helpers/fake-gotrue.ts';

/**
 * QA finding B2: an invited person could not set a password, and nobody could
 * recover one.
 *
 * The flow is exercised the way a browser meets it: a request to the real
 * `/auth/confirm` handler, over the real `@supabase/ssr` server client, against
 * a model of Supabase Auth (`tests/helpers/fake-gotrue.ts`) that answers the way
 * Supabase documents. Cookies go from the handler's response into the next
 * request, as a browser would carry them.
 *
 * What still needs Staging: the hosted Invite and Reset Password templates
 * actually carrying the token hash, the e-mail arriving, and the pages
 * rendering in a browser.
 */

const SITE = 'https://argaman-admin-web.vercel.app';
const INVITED: FakeUser = { id: 'auth-invited', email: 'invited@example.test' };
const EXISTING: FakeUser = { id: 'auth-existing', email: 'existing@example.test' };

/** A browser's cookie jar, as @supabase/ssr reads and writes it. */
class CookieJar {
  private readonly cookies = new Map<string, string>();

  absorb(response: Response & { cookies?: { getAll: () => { name: string; value: string }[] } }) {
    for (const { name, value } of response.cookies?.getAll() ?? []) {
      if (value === '') this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  header(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  names(): string[] {
    return [...this.cookies.keys()];
  }

  /** A server client that reads and writes this jar, as a server action would. */
  client(server: FakeGoTrue) {
    return createServerClient(FAKE_SUPABASE_URL, FAKE_ANON_KEY, {
      cookies: {
        getAll: () => [...this.cookies].map(([name, value]) => ({ name, value })),
        setAll: (toSet) => {
          for (const { name, value } of toSet) {
            if (value === '') this.cookies.delete(name);
            else this.cookies.set(name, value);
          }
        },
      },
      global: { fetch: server.fetch },
      realtime: NO_REALTIME,
    });
  }
}

async function confirm(server: FakeGoTrue, query: string, jar = new CookieJar()) {
  const request = new NextRequest(`${SITE}/auth/confirm?${query}`, {
    headers: jar.header() === '' ? {} : { cookie: jar.header() },
  });
  const response = await handleAuthConfirm(request, {
    supabaseUrl: FAKE_SUPABASE_URL,
    supabaseAnonKey: FAKE_ANON_KEY,
    fetch: server.fetch,
  });
  jar.absorb(response);
  const location = response.headers.get('location') ?? '';
  return { response, jar, location, path: location.replace(SITE, '') };
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the pages a person without a session can reach', () => {
  it('are the sign-in page and the four account-link pages, and nothing else', () => {
    for (const path of [
      '/login',
      '/auth/confirm',
      '/auth/set-password',
      '/auth/forgot-password',
      '/auth/error',
      '/auth/confirm/',
    ]) {
      expect(isPublicPath(path), path).toBe(true);
    }
    for (const path of ['/', '/dashboard', '/portal', '/auth', '/auth/confirmx', '/login-admin']) {
      expect(isPublicPath(path), path).toBe(false);
    }
  });
});

describe('an invitation link', () => {
  it('becomes a session and leads to choosing a password — not to /login', async () => {
    const server = new FakeGoTrue();
    const tokenHash = server.issueEmailLink(INVITED, 'invite');

    const { response, path, location, jar } = await confirm(
      server,
      `token_hash=${tokenHash}&type=invite`,
    );

    expect(response.status).toBe(303);
    expect(path).toBe('/auth/set-password?flow=invite');
    // Signed in by the link: the session cookie is on the redirect itself.
    expect(jar.names().some((name) => name.startsWith('sb-argaman-test-auth-token'))).toBe(true);
    // Nothing of the link travels onward.
    expect(location).not.toContain(tokenHash);
    expect(location).not.toContain('token_hash');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('lets the invited person choose a password, which the auth server then holds', async () => {
    const server = new FakeGoTrue();
    server.registerUser(INVITED);
    const tokenHash = server.issueEmailLink(INVITED, 'invite');
    const { jar } = await confirm(server, `token_hash=${tokenHash}&type=invite`);

    const outcome = await setNewPassword(
      jar.client(server).auth,
      'בטוח-ומגוון-2026',
      'בטוח-ומגוון-2026',
    );

    expect(outcome).toEqual({ ok: true });
    expect(server.passwordOf(INVITED.id)).toBe('בטוח-ומגוון-2026');
  });

  it('works once: the second use is refused as expired or used', async () => {
    const server = new FakeGoTrue();
    const tokenHash = server.issueEmailLink(INVITED, 'invite');

    await confirm(server, `token_hash=${tokenHash}&type=invite`);
    const second = await confirm(server, `token_hash=${tokenHash}&type=invite`);

    expect(second.path).toBe('/auth/error?reason=link_expired');
  });

  it('is refused when it has expired', async () => {
    const server = new FakeGoTrue();
    const tokenHash = server.issueEmailLink(INVITED, 'invite', { expired: true });

    expect((await confirm(server, `token_hash=${tokenHash}&type=invite`)).path).toBe(
      '/auth/error?reason=link_expired',
    );
  });
});

describe('a link that cannot be used', () => {
  it('in the old shape, with its tokens in the #hash, is explained — never sent to /login', async () => {
    const server = new FakeGoTrue();
    // A #hash never reaches a server: the handler sees a bare URL.
    const { path } = await confirm(server, '');
    expect(path).toBe('/auth/error?reason=link_missing');
    expect(server.requests).toEqual([]);
  });

  it('carrying Supabase’s own error is explained with that reason', async () => {
    const server = new FakeGoTrue();
    expect(
      (await confirm(server, 'error=access_denied&error_code=otp_expired&error_description=x'))
        .path,
    ).toBe('/auth/error?reason=link_expired');
    expect((await confirm(server, 'error=server_error')).path).toBe(
      '/auth/error?reason=link_invalid',
    );
  });

  it('with an unknown type is refused without asking the auth server', async () => {
    const server = new FakeGoTrue();
    const { path } = await confirm(server, 'token_hash=hash-1&type=admin');
    expect(path).toBe('/auth/error?reason=link_invalid');
    expect(server.requests).toEqual([]);
  });

  it('during an auth outage is reported as a passing fault, not as a bad link', async () => {
    const server = new FakeGoTrue();
    const tokenHash = server.issueEmailLink(INVITED, 'invite');
    server.outage = true;
    expect((await confirm(server, `token_hash=${tokenHash}&type=invite`)).path).toBe(
      '/auth/error?reason=unexpected',
    );
  });

  it('has a Hebrew explanation for every reason, and an unknown reason reads as unexpected', () => {
    expect(parseAuthFailure('nonsense')).toBe('unexpected');
    for (const message of Object.values(AUTH_FAILURE_MESSAGES)) {
      expect(message).toMatch(/[֐-׿]/);
    }
  });
});

describe('a recovery link', () => {
  it('from the Reset Password e-mail leads to choosing a new password', async () => {
    const server = new FakeGoTrue();
    server.registerUser(EXISTING, 'old-password-1');
    const tokenHash = server.issueEmailLink(EXISTING, 'recovery');

    const { path, jar } = await confirm(server, `token_hash=${tokenHash}&type=recovery`);
    expect(path).toBe('/auth/set-password?flow=recovery');

    expect(
      await setNewPassword(jar.client(server).auth, 'old-password-1', 'old-password-1'),
    ).toEqual({ ok: false, problem: 'same_as_old' });
    expect(
      await setNewPassword(jar.client(server).auth, 'new-password-2', 'new-password-2'),
    ).toEqual({ ok: true });
    expect(server.passwordOf(EXISTING.id)).toBe('new-password-2');
  });

  it('requested from this browser, as a PKCE code, is exchanged with the stored verifier', async () => {
    const server = new FakeGoTrue();
    server.registerUser(EXISTING, 'old-password-1');
    const browser = new CookieJar();

    await requestPasswordReset(browser.client(server).auth, EXISTING.email, `${SITE}/auth/confirm`);
    const sent = server.recoveries.at(-1);
    expect(sent?.redirectTo).toBe(`${SITE}/auth/confirm`);
    expect(sent?.authCode).not.toBeNull();

    const { path } = await confirm(server, `code=${sent!.authCode!}`, browser);
    expect(path).toBe('/auth/set-password?flow=recovery');
  });

  it('as a PKCE code opened in a different browser is refused, not signed in', async () => {
    const server = new FakeGoTrue();
    server.registerUser(EXISTING, 'old-password-1');
    await requestPasswordReset(
      new CookieJar().client(server).auth,
      EXISTING.email,
      `${SITE}/auth/confirm`,
    );
    const code = server.recoveries.at(-1)!.authCode!;

    const { path, jar } = await confirm(server, `code=${code}`, new CookieJar());
    expect(path).toBe('/auth/error?reason=link_invalid');
    expect(jar.names().some((name) => name === 'sb-argaman-test-auth-token')).toBe(false);
  });
});

describe('asking for a reset', () => {
  it('answers exactly the same for an address that exists and one that does not', async () => {
    const server = new FakeGoTrue();
    server.registerUser(EXISTING, 'old-password-1');

    const known = await requestPasswordReset(
      new CookieJar().client(server).auth,
      EXISTING.email,
      `${SITE}/auth/confirm`,
    );
    const unknown = await requestPasswordReset(
      new CookieJar().client(server).auth,
      'nobody@example.test',
      `${SITE}/auth/confirm`,
    );

    expect(known).toBe('sent');
    expect(unknown).toBe('sent');
  });

  it('answers the same when the auth server is down, and for nonsense', async () => {
    const server = new FakeGoTrue();
    server.outage = true;
    expect(
      await requestPasswordReset(
        new CookieJar().client(server).auth,
        'a@b.test',
        `${SITE}/auth/confirm`,
      ),
    ).toBe('sent');
    expect(
      await requestPasswordReset(
        new CookieJar().client(server).auth,
        'not-an-address',
        `${SITE}/auth/confirm`,
      ),
    ).toBe('sent');
    expect(RESET_REQUESTED_MESSAGE).toContain('אם הכתובת רשומה');
  });

  it('builds the link back to this site from the request, and refuses a host that is not one', () => {
    const headers = (values: Record<string, string>) => (name: string) => values[name] ?? null;
    expect(requestOrigin(headers({ host: 'argaman-admin-web.vercel.app' }))).toBe(SITE);
    expect(requestOrigin(headers({ host: '127.0.0.1:3000' }))).toBe('http://127.0.0.1:3000');
    expect(
      requestOrigin(
        headers({
          'x-forwarded-host': 'argaman-admin-web.vercel.app',
          'x-forwarded-proto': 'https',
          host: 'internal:3000',
        }),
      ),
    ).toBe(SITE);
    expect(requestOrigin(headers({ host: 'evil.test/phish?x=' }))).toBeNull();
    expect(requestOrigin(headers({}))).toBeNull();
  });
});

describe('choosing a password', () => {
  it('refuses a short one, a mismatch and an overlong one before asking anybody', async () => {
    expect(checkNewPassword('short', 'short')).toBe('too_short');
    expect(checkNewPassword('long-enough-1', 'long-enough-2')).toBe('mismatch');
    expect(checkNewPassword('א'.repeat(40), 'א'.repeat(40))).toBe('too_long');
    expect(checkNewPassword('long-enough-1', 'long-enough-1')).toBeNull();

    const neverCalled = { updateUser: vi.fn() };
    expect(await setNewPassword(neverCalled, 'short', 'short')).toEqual({
      ok: false,
      problem: 'too_short',
    });
    expect(neverCalled.updateUser).not.toHaveBeenCalled();
  });

  it('without the link’s session is refused as such, so the page can send the person back to it', async () => {
    const server = new FakeGoTrue();
    expect(
      await setNewPassword(new CookieJar().client(server).auth, 'long-enough-1', 'long-enough-1'),
    ).toEqual({
      ok: false,
      problem: 'session_missing',
    });
  });

  it('has a Hebrew message for every problem', () => {
    for (const message of Object.values(PASSWORD_PROBLEM_MESSAGES)) {
      expect(message).toMatch(/[֐-׿]/);
    }
  });

  it('decides the destination by the link, never by anything a person could add to it', async () => {
    const auth = {
      verifyOtp: vi.fn(() => Promise.resolve({ error: null })),
      exchangeCodeForSession: vi.fn(() =>
        Promise.resolve({ data: { redirectType: null }, error: null }),
      ),
    };
    const link = readAuthLink(
      new URL(`${SITE}/auth/confirm?token_hash=h&type=invite&next=https://evil.test`),
    );
    expect(await completeAuthLink(auth, link)).toEqual({
      ok: true,
      destination: '/auth/set-password?flow=invite',
    });
  });
});

// ---------------------------------------------------------------------------
// The mobile app takes no part, so nothing can arrive broken there.
// ---------------------------------------------------------------------------

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

function sources(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory)) {
    if (entry === 'node_modules' || entry === '.expo') continue;
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) found.push(...sources(path));
    else if (/\.(ts|tsx)$/.test(entry)) found.push(path);
  }
  return found;
}

describe('where account links may land', () => {
  it('is never the mobile app, which handles none', () => {
    const mobile = [
      ...sources(join(ROOT, 'apps/mobile-app')),
      ...sources(join(ROOT, 'packages/mobile-core/src')),
    ];
    const handling = mobile.filter((file) =>
      /verifyOtp|exchangeCodeForSession|getInitialURL/.test(readFileSync(file, 'utf8')),
    );
    expect(handling).toEqual([]);

    /*
     * The phone may ASK for a reset — the sign-in's "שכחתי סיסמה" (owner
     * instruction, 2026-09-28, item 9) — but never handle the link: the
     * request names no redirect of its own, so the mail still lands on the
     * web's /auth/confirm like every other account link.
     */
    const requesting = mobile.filter((file) =>
      readFileSync(file, 'utf8').includes('resetPasswordForEmail'),
    );
    expect(requesting.map((file) => file.slice(ROOT.length).replaceAll('\\', '/'))).toEqual([
      'packages/mobile-core/src/session.tsx',
    ]);
    const session = readFileSync(join(ROOT, 'packages/mobile-core/src/session.tsx'), 'utf8');
    // The bare one-argument call: no options object, so no redirect override.
    expect(session).toMatch(/resetPasswordForEmail\(email\.trim\(\)\)/);

    const config = readFileSync(join(ROOT, 'supabase/config.toml'), 'utf8');
    const redirects = /additional_redirect_urls = \[([^\]]*)\]/.exec(config)?.[1] ?? '';
    expect(redirects).toContain('/auth/confirm');
    expect(redirects).not.toMatch(/argaman:\/\//);
  });

  it('is /auth/confirm with a token hash, in both e-mail templates', () => {
    for (const [template, type] of [
      ['invite.html', 'invite'],
      ['recovery.html', 'recovery'],
    ] as const) {
      const html = readFileSync(join(ROOT, 'supabase/templates', template), 'utf8');
      expect(html).toContain(
        `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=${type}`,
      );
      expect(html).not.toContain('{{ .ConfirmationURL }}');
    }
  });
});
