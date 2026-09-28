import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServerClient } from '@supabase/ssr';

import { SIGN_OUT_SCOPE } from '@argaman/shared-types';

import { NO_REALTIME } from '../../apps/admin-web/src/lib/supabase/no-realtime.ts';
import { refusalAwareFetch } from '../../packages/mobile-core/src/session-refusal.ts';
import { FAKE_ANON_KEY, FAKE_SUPABASE_URL, FakeGoTrue } from '../helpers/fake-gotrue.ts';
import type { FakeUser } from '../helpers/fake-gotrue.ts';

/**
 * What each app does when the server says its session is over.
 *
 * The server half — a token whose session ended is refused on its next request
 * — is proven against the real database in
 * `tests/integration/session-revocation.test.ts`. This is the client half.
 *
 *   * **The web.** Every request passes through the proxy (`src/proxy.ts`),
 *     which asks Supabase Auth `getUser()` and sends a caller with no user to
 *     /login (the condition is pinned in `admin-proxy.test.ts`). Here the same
 *     `@supabase/ssr` server client, over a browser's cookies, meets an auth
 *     server whose session for that browser has been ended elsewhere.
 *   * **The phone.** `refusalAwareFetch` sits under the app's API client and
 *     tells the session provider when a response means the session or the
 *     account is gone; the provider then asks `GET /me`, whose refusal signs
 *     out (`bootstrap.test.ts`, `mobile-session-restore.test.ts`), and the
 *     offline provider seals unsent work (`tests/offline/custody.test.ts`).
 */

const PERSON: FakeUser = { id: '5d1b7b0e-4f7e-4b8e-9f43-6f0f3c1b2a10', email: 'tech@example.test' };

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** A browser's cookie jar, as @supabase/ssr reads and writes it. */
function browserJar(server: FakeGoTrue) {
  const cookies = new Map<string, string>();
  const client = () =>
    createServerClient(FAKE_SUPABASE_URL, FAKE_ANON_KEY, {
      cookies: {
        getAll: () => [...cookies].map(([name, value]) => ({ name, value })),
        setAll: (toSet) => {
          for (const { name, value } of toSet) {
            if (value === '') cookies.delete(name);
            else cookies.set(name, value);
          }
        },
      },
      global: { fetch: server.fetch },
      realtime: NO_REALTIME,
    });
  return { cookies, client };
}

describe('the web, when the browser’s session has been ended elsewhere', () => {
  it('finds no user on the next request, which is what sends the proxy to /login', async () => {
    const server = new FakeGoTrue();
    server.registerUser(PERSON, 'password-1');
    const browser = browserJar(server);
    const tokenHash = server.issueEmailLink(PERSON, 'recovery');
    await browser.client().auth.verifyOtp({ token_hash: tokenHash, type: 'recovery' });
    expect((await browser.client().auth.getUser()).data.user?.id).toBe(PERSON.id);

    // The phone: "sign out of every device".
    const phone = server.signIn(PERSON);
    const phoneBrowser = browserJar(server);
    await phoneBrowser
      .client()
      .auth.setSession({ access_token: phone.access_token, refresh_token: phone.refresh_token });
    await phoneBrowser.client().auth.signOut({ scope: SIGN_OUT_SCOPE.everywhere });

    // The office browser's cookie still holds an unexpired access token.
    const { data, error } = await browser.client().auth.getUser();
    expect(data.user).toBeNull();
    expect(error).not.toBeNull();
    const asked = server.requests.filter((request) => request.path === '/auth/v1/user');
    expect(asked.at(-1)?.method).toBe('GET');
    // And the dead session is taken out of the browser's cookies, so the
    // sign-in page starts clean.
    expect([...browser.cookies.keys()].some((name) => name.startsWith('sb-argaman-test'))).toBe(
      false,
    );
  });
});

describe('the phone’s API client, watching for a refused session', () => {
  function respond(status: number, body: unknown) {
    return () =>
      (() =>
        Promise.resolve(
          new Response(JSON.stringify(body), {
            status,
            headers: { 'Content-Type': 'application/json' },
          }),
        )) as typeof globalThis.fetch;
  }

  const refusal = (code: string) => ({
    success: false,
    error: { code, message: 'x' },
    meta: { request_id: 'r' },
  });

  it.each([
    [401, 'UNAUTHENTICATED'],
    [403, 'ACCOUNT_DISABLED'],
  ])('tells the provider on %i %s, and leaves the response readable', async (status, code) => {
    const onRefused = vi.fn();
    const fetch = refusalAwareFetch(respond(status, refusal(code)), onRefused);

    const response = await fetch('https://api.test/functions/v1/api/visits');

    expect(onRefused).toHaveBeenCalledTimes(1);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(code);
  });

  it.each([
    [403, refusal('ROLE_NOT_PERMITTED')],
    [403, refusal('CROSS_TENANT_ACCESS_DENIED')],
    [429, refusal('RATE_LIMITED')],
    [401, { message: 'gateway said no' }],
    [200, { success: true, data: {}, meta: { request_id: 'r' } }],
  ])('says nothing on %i %j', async (status, body) => {
    const onRefused = vi.fn();
    const fetch = refusalAwareFetch(respond(status, body), onRefused);

    await fetch('https://api.test/functions/v1/api/visits');

    expect(onRefused).not.toHaveBeenCalled();
  });

  it('says nothing about GET /me, whose refusal is already the provider’s answer', async () => {
    const onRefused = vi.fn();
    const fetch = refusalAwareFetch(respond(401, refusal('UNAUTHENTICATED')), onRefused);

    await fetch('https://api.test/functions/v1/api/me');
    await fetch('https://api.test/functions/v1/api/me/preferences', { method: 'PATCH' });

    // The preferences write is an ordinary request; only the identity check is exempt.
    expect(onRefused).toHaveBeenCalledTimes(1);
  });

  it('passes a network failure through untouched', async () => {
    const onRefused = vi.fn();
    const fetch = refusalAwareFetch(
      () => () => Promise.reject(new TypeError('Network request failed')),
      onRefused,
    );

    await expect(fetch('https://api.test/functions/v1/api/visits')).rejects.toThrow(TypeError);
    expect(onRefused).not.toHaveBeenCalled();
  });
});
