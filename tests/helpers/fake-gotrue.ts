/**
 * A small, honest model of the Supabase Auth (GoTrue) server, for the real
 * supabase-js client to talk to in Node.
 *
 * It implements only the endpoints the tests exercise, and each one does what
 * Supabase documents it to do:
 *
 *   * `POST /auth/v1/token?grant_type=refresh_token` — rotates a live refresh
 *     token into a new session, and refuses a revoked or unknown one with a
 *     400 `refresh_token_not_found`.
 *   * `POST /auth/v1/token?grant_type=password` — signs in; one 400
 *     `invalid_credentials` for any wrong address or password, and Staging's
 *     own 429 once `passwordGrantAllowance` is spent.
 *   * `POST /auth/v1/logout?scope=…` — `local` revokes the calling session,
 *     `global` revokes every session of the calling user, `others` every one
 *     but the caller's.
 *   * `POST /auth/v1/verify` — exchanges an e-mailed token hash for a session,
 *     once; a used, expired or unknown hash is a 403 `otp_expired`, which is
 *     what Supabase answers for all three.
 *   * `POST /auth/v1/recover` — always 200, whether or not the address has an
 *     account; for one that does, a PKCE flow is opened for the challenge sent.
 *   * `POST /auth/v1/token?grant_type=pkce` — exchanges that flow's code for a
 *     session, only with the verifier whose S256 digest is the challenge.
 *   * `PUT /auth/v1/user` — changes the password of the session's user;
 *     refuses the same password (`same_password`) and a short one
 *     (`weak_password`). A change ends every *other* session the user holds,
 *     as GoTrue does (`models.User.UpdatePassword` →
 *     `LogoutAllExceptMe`, v2.197.0 — the version Staging reports at
 *     `/auth/v1/health`).
 *   * `GET /auth/v1/user` — the user behind a token, refused with a 403
 *     `session_not_found` once the token's session has ended and a 403
 *     `user_banned` for a banned user (`requireAuthentication` /
 *     `maybeLoadUserOrSession`, v2.197.0). This is the call the web proxy and
 *     the Edge Function make on every request. The user object carries its
 *     `factors`, which is what supabase-js lists factors and computes the next
 *     level from. A password sign-in opens a session at `aal1` whatever
 *     factors the account holds.
 *   * The second factor (Doc 2 §19.2), TOTP only, as Supabase Auth documents
 *     it: `POST /factors` enrols an unverified factor and returns its secret,
 *     `otpauth://` URI and QR code once; `POST /factors/:id/challenge` opens a
 *     five-minute challenge; `POST /factors/:id/verify` checks the code with
 *     RFC 6238 (one step of drift either way), marks the factor verified and
 *     answers with the same session raised to `aal2` — the access token's
 *     `aal` and `amr` claims say so, and a refresh keeps it;
 *     `DELETE /factors/:id` unenrols, refusing a verified factor from an `aal1`
 *     session (`insufficient_aal`). A wrong code is `mfa_verification_failed`,
 *     a used or stale challenge `mfa_challenge_expired`.
 *   * The admin half, with the service role key: `GET` and `DELETE
 *     /admin/users/:id/factors[/:factorId]`, what the Edge Function's identity
 *     adapter calls to remove a factor.
 *
 * Session ids are uuids, as Supabase's are, so a test can copy the live ones
 * into a real `auth.sessions` table (`sessionRows`) and let the API's own
 * session check read them. Factors can be mirrored into a database through a
 * `FactorSink`, the way Supabase Auth keeps them in `auth.mfa_factors` beside
 * the application's own tables, so a test can run the API's gate against what
 * this server did.
 *
 * What it is not: the real server. Everything a test proves with it is what
 * *our code and supabase-js* do given those documented answers. Whether the
 * hosted Supabase Auth actually honours the scopes is a Staging check, and the
 * tests that use this say so.
 *
 * The network is switchable. `online = false` makes every request reject the
 * way a phone with no radio does — a `TypeError` from `fetch` — which
 * supabase-js turns into an `AuthRetryableFetchError`. `outage = true` answers
 * 503 instead, the auth server's own retryable failure.
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto';

import { createClient } from '@supabase/supabase-js';

import { transientRefreshFailureFetch } from '../../packages/mobile-core/src/auth-restore.ts';

import {
  authStorageKeyFor,
  mobileAuthOptions,
} from '../../packages/mobile-core/src/auth-restore.ts';
import type { KeyValueStore } from '../../packages/mobile-core/src/chunked-storage.ts';

import { base32Encode, verifyTotp } from './totp.ts';

export interface FakeUser {
  id: string;
  email: string;
}

interface ServerSession {
  id: string;
  userId: string;
  refreshToken: string;
  revoked: boolean;
  /** The authenticator assurance level: `aal2` once a factor was verified in this session. */
  aal: 'aal1' | 'aal2';
}

/** A second factor as the fake holds it. The secret stays inside the fake, as it stays in Supabase. */
export interface FakeFactor {
  id: string;
  userId: string;
  friendlyName: string;
  factorType: 'totp';
  status: 'unverified' | 'verified';
  secret: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * Where factor changes are mirrored — a test database's `auth.mfa_factors`,
 * as Supabase Auth writes them. Never given the secret.
 */
export interface FactorSink {
  save: (factor: Omit<FakeFactor, 'secret'>) => Promise<void>;
  remove: (factorId: string) => Promise<void>;
}

export interface StoredSessionJson {
  access_token: string;
  token_type: 'bearer';
  expires_in: number;
  expires_at: number;
  refresh_token: string;
  user: Record<string, unknown>;
}

export interface RecordedRequest {
  method: string;
  path: string;
  scope: string | null;
}

export const FAKE_SUPABASE_URL = 'https://argaman-test.supabase.co';
export const FAKE_ANON_KEY = 'anon-key-for-tests-only';
/** What the admin endpoints accept as the service role key. Not a real key of anything. */
export const FAKE_SERVICE_ROLE_KEY = 'service-role-key-for-tests-only';
export const FAKE_STORAGE_KEY = authStorageKeyFor(FAKE_SUPABASE_URL);

type ClientOptions = NonNullable<Parameters<typeof createClient>[2]>;
type RealtimeTransport = NonNullable<NonNullable<ClientOptions['realtime']>['transport']>;

/**
 * supabase-js constructs its realtime client eagerly, and Node 20 has no
 * WebSocket. Nothing in these tests subscribes to realtime, so the transport
 * exists only to let the client be built — and fails loudly if it is ever used.
 */
const UNUSED_REALTIME_TRANSPORT = class {
  constructor() {
    throw new Error('realtime is not used by these tests');
  }
} as unknown as RealtimeTransport;

/**
 * The installed app's Supabase client, over a given store and a model server.
 *
 * The app's own auth options, with one change: the background refresh ticker
 * is off. The provider starts it with the foreground; in a test, the test
 * decides when a refresh is attempted rather than a 30-second timer.
 */
export function appSupabaseClient(
  storage: KeyValueStore,
  server: FakeGoTrue,
  options: { normalizeTransientRefresh?: boolean } = {},
) {
  return createClient(FAKE_SUPABASE_URL, FAKE_ANON_KEY, {
    auth: { ...mobileAuthOptions(storage, FAKE_STORAGE_KEY), autoRefreshToken: false },
    // The same fetch the installed app uses, unless a test asks for supabase-js
    // on its own to show what the wrapper is for.
    global: {
      fetch:
        options.normalizeTransientRefresh === false
          ? server.fetch
          : transientRefreshFailureFetch(server.fetch),
    },
    realtime: { transport: UNUSED_REALTIME_TRANSPORT },
  });
}

function base64url(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}

function jwtFor(userId: string, sessionId: string, exp: number, aal: 'aal1' | 'aal2'): string {
  const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const now = Math.floor(Date.now() / 1000);
  const amr =
    aal === 'aal2'
      ? [
          { method: 'totp', timestamp: now },
          { method: 'password', timestamp: now },
        ]
      : [{ method: 'password', timestamp: now }];
  const payload = base64url(
    JSON.stringify({ sub: userId, session_id: sessionId, exp, role: 'authenticated', aal, amr }),
  );
  return `${header}.${payload}.unsigned`;
}

/**
 * A plain supabase-js client over the fake — what the web application's
 * server or a script holds: no storage, no refresh ticker. With the service
 * role key it is the Edge Function's admin client.
 */
export function plainSupabaseClient(server: FakeGoTrue, key: string = FAKE_ANON_KEY) {
  return createClient(FAKE_SUPABASE_URL, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: server.fetch },
    realtime: { transport: UNUSED_REALTIME_TRANSPORT },
  });
}

function sessionIdFromJwt(jwt: string): string | null {
  const payload = jwt.split('.')[1];
  if (payload === undefined) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      session_id?: unknown;
    };
    return typeof parsed.session_id === 'string' ? parsed.session_id : null;
  } catch {
    return null;
  }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    // Supabase Auth stamps its API version; supabase-js reads an error's `code`
    // from the body only when this header says 2024-01-01 or later.
    headers: { 'Content-Type': 'application/json', 'X-Supabase-Api-Version': '2024-01-01' },
  });
}

export class FakeGoTrue {
  online = true;
  outage = false;
  /** What an outage answers. 503 by default; any status, and an HTML body, on request. */
  outageStatus = 503;
  outageHtml = false;
  readonly requests: RecordedRequest[] = [];
  /** Password sign-ins answered before the throttle answers 429; null never throttles. */
  passwordGrantAllowance: number | null = null;
  private passwordGrants = 0;

  private readonly users = new Map<string, FakeUser>();
  private readonly sessions = new Map<string, ServerSession>();
  private readonly bannedUsers = new Set<string>();
  private readonly passwords = new Map<string, string>();
  private readonly emailLinks = new Map<
    string,
    { userId: string; type: string; expired: boolean; used: boolean }
  >();
  private readonly pkceFlows = new Map<
    string,
    { userId: string; challenge: string; method: string; used: boolean }
  >();
  /** Every reset request, as the mail server would have seen it. */
  readonly recoveries: { email: string; redirectTo: string | null; authCode: string | null }[] = [];
  private counter = 0;
  private readonly factors = new Map<string, FakeFactor>();
  private readonly challenges = new Map<
    string,
    { factorId: string; expiresAt: number; used: boolean }
  >();
  private readonly factorSink: FactorSink | null;

  constructor(options: { factorSink?: FactorSink } = {}) {
    this.factorSink = options.factorSink ?? null;
  }

  /** The factors an account holds, secrets included — what the phone's authenticator app knows. */
  factorsOf(userId: string): FakeFactor[] {
    return [...this.factors.values()].filter((factor) => factor.userId === userId);
  }

  /** An account that exists, with a password (or none yet, as after an invitation). */
  registerUser(user: FakeUser, password: string | null = null): void {
    this.users.set(user.id, user);
    if (password !== null) this.passwords.set(user.id, password);
  }

  passwordOf(userId: string): string | null {
    return this.passwords.get(userId) ?? null;
  }

  /** The token hash an Invite or Reset Password e-mail would carry. */
  issueEmailLink(user: FakeUser, type: string, options: { expired?: boolean } = {}): string {
    this.users.set(user.id, user);
    this.counter += 1;
    const tokenHash = `hash-${String(this.counter)}-${type}`;
    this.emailLinks.set(tokenHash, {
      userId: user.id,
      type,
      expired: options.expired ?? false,
      used: false,
    });
    return tokenHash;
  }

  /** Signs a user in on "a device", returning what supabase-js would persist. */
  signIn(user: FakeUser, options: { expiresInSeconds?: number } = {}): StoredSessionJson {
    this.users.set(user.id, user);
    return this.sessionJson(this.openSession(user.id), options.expiresInSeconds ?? 3600);
  }

  /**
   * Every session that is still live, as rows of `auth.sessions` would hold
   * them. GoTrue keeps its sessions in the project's own database; a test
   * that wants the API to see them copies these rows there.
   */
  sessionRows(): { id: string; userId: string }[] {
    return [...this.sessions.values()]
      .filter((session) => !session.revoked)
      .map((session) => ({ id: session.id, userId: session.userId }));
  }

  /** A stored session whose access token has already expired, as after a night offline. */
  signInExpired(user: FakeUser): StoredSessionJson {
    return this.signIn(user, { expiresInSeconds: -3600 });
  }

  ban(userId: string): void {
    this.bannedUsers.add(userId);
  }

  /** What an administrator disabling the account does to its sessions. */
  revokeAll(userId: string): void {
    for (const session of this.sessions.values()) {
      if (session.userId === userId) session.revoked = true;
    }
  }

  liveSessionsFor(userId: string): number {
    return [...this.sessions.values()].filter((s) => s.userId === userId && !s.revoked).length;
  }

  isLive(refreshTokenOrSession: StoredSessionJson): boolean {
    return [...this.sessions.values()].some(
      (s) => !s.revoked && s.refreshToken === refreshTokenOrSession.refresh_token,
    );
  }

  readonly fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
    this.handle(input, init);

  private async handle(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
    const method = (init?.method ?? 'GET').toUpperCase();
    this.requests.push({ method, path: url.pathname, scope: url.searchParams.get('scope') });

    if (!this.online) return Promise.reject(new TypeError('Network request failed'));
    if (this.outage) {
      return Promise.resolve(
        this.outageHtml
          ? new Response('<html><body>upstream error</body></html>', {
              status: this.outageStatus,
              headers: { 'Content-Type': 'text/html' },
            })
          : json(this.outageStatus, { msg: 'Service Unavailable' }),
      );
    }

    const raw = typeof init?.body === 'string' ? init.body : '{}';
    const bearer = new Headers(init?.headers).get('Authorization') ?? '';
    const jwt = bearer.replace(/^Bearer\s+/i, '');

    const factorPath = /^\/auth\/v1\/factors\/([^/]+)(\/challenge|\/verify)?$/.exec(url.pathname);
    const adminFactorPath = /^\/auth\/v1\/admin\/users\/([^/]+)\/factors(?:\/([^/]+))?$/.exec(
      url.pathname,
    );

    if (adminFactorPath !== null) {
      if (jwt !== FAKE_SERVICE_ROLE_KEY) {
        return json(403, { code: 'not_admin', msg: 'User not allowed' });
      }
      return this.adminFactors(method, adminFactorPath[1]!, adminFactorPath[2] ?? null);
    }

    if (method === 'POST' && url.pathname === '/auth/v1/factors') {
      const body = JSON.parse(raw) as {
        factor_type?: string;
        friendly_name?: string;
        issuer?: string;
      };
      return this.enroll(jwt, body);
    }
    if (factorPath !== null && method === 'POST' && factorPath[2] === '/challenge') {
      return this.challenge(jwt, factorPath[1]!);
    }
    if (factorPath !== null && method === 'POST' && factorPath[2] === '/verify') {
      const body = JSON.parse(raw) as { challenge_id?: string; code?: string };
      return this.verifyFactor(jwt, factorPath[1]!, body.challenge_id ?? '', body.code ?? '');
    }
    if (factorPath !== null && method === 'DELETE' && factorPath[2] === undefined) {
      return this.unenroll(jwt, factorPath[1]!);
    }

    if (method === 'POST' && url.pathname === '/auth/v1/token') {
      if (url.searchParams.get('grant_type') === 'password') {
        const body = JSON.parse(raw) as { email?: string; password?: string };
        return Promise.resolve(this.passwordGrant(body.email ?? '', body.password ?? ''));
      }
      if (url.searchParams.get('grant_type') === 'pkce') {
        const body = JSON.parse(raw) as { auth_code?: string; code_verifier?: string };
        return Promise.resolve(this.exchangePkce(body.auth_code ?? '', body.code_verifier ?? ''));
      }
      const body = JSON.parse(raw) as { refresh_token?: string };
      return Promise.resolve(this.refresh(body.refresh_token ?? ''));
    }

    if (method === 'POST' && url.pathname === '/auth/v1/verify') {
      const body = JSON.parse(raw) as { token_hash?: string; type?: string };
      return Promise.resolve(this.verify(body.token_hash ?? '', body.type ?? ''));
    }

    if (method === 'POST' && url.pathname === '/auth/v1/recover') {
      const body = JSON.parse(raw) as {
        email?: string;
        code_challenge?: string;
        code_challenge_method?: string;
      };
      return Promise.resolve(this.recover(body, url.searchParams.get('redirect_to')));
    }

    if (method === 'PUT' && url.pathname === '/auth/v1/user') {
      const body = JSON.parse(raw) as { password?: string };
      return Promise.resolve(this.updatePassword(jwt, body.password ?? ''));
    }

    if (method === 'GET' && url.pathname === '/auth/v1/user') {
      return Promise.resolve(this.userOf(jwt));
    }

    if (method === 'POST' && url.pathname === '/auth/v1/logout') {
      const headers = new Headers(init?.headers);
      const jwt = (headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
      return Promise.resolve(this.logout(jwt, url.searchParams.get('scope') ?? 'global'));
    }

    return Promise.resolve(json(404, { msg: `not modelled: ${method} ${url.pathname}` }));
  }

  // ------------------------------------------------------------------------
  // The second factor
  // ------------------------------------------------------------------------

  private liveSession(jwt: string): ServerSession | null {
    const sessionId = sessionIdFromJwt(jwt);
    const session = sessionId === null ? undefined : this.sessions.get(sessionId);
    return session === undefined || session.revoked ? null : session;
  }

  private async enroll(
    jwt: string,
    body: { factor_type?: string; friendly_name?: string; issuer?: string },
  ): Promise<Response> {
    const session = this.liveSession(jwt);
    if (session === null) return json(401, { code: 'session_not_found', msg: 'Session not found' });
    if (body.factor_type !== 'totp') {
      return json(422, { code: 'mfa_factor_type_not_supported', msg: 'Only TOTP is modelled' });
    }
    const friendlyName = body.friendly_name ?? '';
    if (
      friendlyName !== '' &&
      this.factorsOf(session.userId).some((factor) => factor.friendlyName === friendlyName)
    ) {
      return json(422, {
        code: 'mfa_factor_name_conflict',
        msg: `A factor with the friendly name "${friendlyName}" for this user already exists`,
      });
    }

    const user = this.users.get(session.userId)!;
    const secret = base32Encode(randomBytes(20));
    const now = new Date().toISOString();
    const factor: FakeFactor = {
      id: randomUUID(),
      userId: session.userId,
      friendlyName,
      factorType: 'totp',
      status: 'unverified',
      secret,
      createdAt: now,
      updatedAt: now,
    };
    this.factors.set(factor.id, factor);
    await this.factorSink?.save(withoutSecret(factor));

    const issuer = body.issuer ?? 'argaman-test';
    const uri =
      `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(user.email)}` +
      `?secret=${secret}&issuer=${encodeURIComponent(issuer)}`;
    return json(200, {
      id: factor.id,
      type: 'totp',
      friendly_name: friendlyName,
      // Supabase answers with the SVG markup; supabase-js turns it into a data URL.
      totp: { qr_code: '<svg xmlns="http://www.w3.org/2000/svg"></svg>', secret, uri },
    });
  }

  private challenge(jwt: string, factorId: string): Response {
    const session = this.liveSession(jwt);
    if (session === null) return json(401, { code: 'session_not_found', msg: 'Session not found' });
    const factor = this.factors.get(factorId);
    if (factor?.userId !== session.userId) {
      return json(404, { code: 'mfa_factor_not_found', msg: 'Factor not found' });
    }
    const id = randomUUID();
    const expiresAt = Math.floor(Date.now() / 1000) + 300;
    this.challenges.set(id, { factorId, expiresAt, used: false });
    return json(200, { id, type: 'totp', expires_at: expiresAt });
  }

  private async verifyFactor(
    jwt: string,
    factorId: string,
    challengeId: string,
    code: string,
  ): Promise<Response> {
    const session = this.liveSession(jwt);
    if (session === null) return json(401, { code: 'session_not_found', msg: 'Session not found' });
    const factor = this.factors.get(factorId);
    if (factor?.userId !== session.userId) {
      return json(404, { code: 'mfa_factor_not_found', msg: 'Factor not found' });
    }
    const challenge = this.challenges.get(challengeId);
    if (
      challenge === undefined ||
      challenge.used ||
      challenge.factorId !== factorId ||
      challenge.expiresAt < Math.floor(Date.now() / 1000)
    ) {
      return json(422, {
        code: 'mfa_challenge_expired',
        msg: 'MFA challenge has expired, verify against another challenge or create a new challenge.',
      });
    }
    if (!verifyTotp(factor.secret, code)) {
      return json(422, { code: 'mfa_verification_failed', msg: 'Invalid TOTP code entered' });
    }

    challenge.used = true;
    if (factor.status !== 'verified') {
      factor.status = 'verified';
      factor.updatedAt = new Date().toISOString();
      await this.factorSink?.save(withoutSecret(factor));
    }
    // The same session, at the second level, with a rotated refresh token.
    session.aal = 'aal2';
    this.counter += 1;
    session.refreshToken = `refresh-${String(this.counter)}-${session.userId}`;
    return json(200, this.sessionJson(session, 3600));
  }

  private async unenroll(jwt: string, factorId: string): Promise<Response> {
    const session = this.liveSession(jwt);
    if (session === null) return json(401, { code: 'session_not_found', msg: 'Session not found' });
    const factor = this.factors.get(factorId);
    if (factor?.userId !== session.userId) {
      return json(404, { code: 'mfa_factor_not_found', msg: 'Factor not found' });
    }
    if (factor.status === 'verified' && session.aal !== 'aal2') {
      return json(403, {
        code: 'insufficient_aal',
        msg: 'AAL2 required to unenroll verified factor',
      });
    }
    this.factors.delete(factorId);
    await this.factorSink?.remove(factorId);
    return json(200, { id: factorId });
  }

  private async adminFactors(
    method: string,
    userId: string,
    factorId: string | null,
  ): Promise<Response> {
    if (method === 'GET' && factorId === null) {
      return json(200, this.factorsOf(userId).map(factorJson));
    }
    if (method === 'DELETE' && factorId !== null) {
      const factor = this.factors.get(factorId);
      if (factor?.userId !== userId) {
        return json(404, { code: 'mfa_factor_not_found', msg: 'Factor not found' });
      }
      this.factors.delete(factorId);
      await this.factorSink?.remove(factorId);
      return json(200, factorJson(factor));
    }
    return json(404, { msg: `not modelled: ${method} admin factors` });
  }

  private openSession(userId: string): ServerSession {
    this.counter += 1;
    const session: ServerSession = {
      id: randomUUID(),
      userId,
      refreshToken: `refresh-${String(this.counter)}-${userId}`,
      revoked: false,
      aal: 'aal1',
    };
    this.sessions.set(session.id, session);
    return session;
  }

  /**
   * `POST /auth/v1/token?grant_type=password`.
   *
   * One answer for an unknown address and a wrong password, as Supabase gives.
   * Past `passwordGrantAllowance` attempts it answers what Staging answered on
   * 2026-09-27 at the 40th attempt from one address: 429 with
   * `over_request_rate_limit` in `error_code` and a numeric `code`.
   */
  private passwordGrant(email: string, password: string): Response {
    this.passwordGrants += 1;
    if (this.passwordGrantAllowance !== null && this.passwordGrants > this.passwordGrantAllowance) {
      return json(429, {
        code: 429,
        error_code: 'over_request_rate_limit',
        msg: 'Request rate limit reached',
      });
    }
    const user = [...this.users.values()].find((candidate) => candidate.email === email);
    if (user === undefined || this.passwords.get(user.id) !== password) {
      return json(400, {
        code: 400,
        error_code: 'invalid_credentials',
        msg: 'Invalid login credentials',
      });
    }
    if (this.bannedUsers.has(user.id)) {
      return json(400, { code: 400, error_code: 'user_banned', msg: 'User is banned' });
    }
    // A password alone is the first level, whatever factors the account has.
    return json(200, this.sessionJson(this.openSession(user.id), 3600));
  }

  /** `GET /auth/v1/user`: the session must still exist and the user must not be banned. */
  private userOf(jwt: string): Response {
    const sessionId = sessionIdFromJwt(jwt);
    const session = sessionId === null ? undefined : this.sessions.get(sessionId);
    if (session === undefined || session.revoked) {
      return json(403, {
        code: 'session_not_found',
        error_code: 'session_not_found',
        msg: 'Session from session_id claim in JWT does not exist',
      });
    }
    if (this.bannedUsers.has(session.userId)) {
      return json(403, { code: 'user_banned', error_code: 'user_banned', msg: 'User is banned' });
    }
    return json(200, this.sessionJson(session, 3600).user);
  }

  private verify(tokenHash: string, type: string): Response {
    const link = this.emailLinks.get(tokenHash);
    if (link === undefined || link.used || link.expired || link.type !== type) {
      return json(403, {
        code: 'otp_expired',
        error_code: 'otp_expired',
        msg: 'Email link is invalid or has expired',
      });
    }
    link.used = true;
    return json(200, this.sessionJson(this.openSession(link.userId), 3600));
  }

  private recover(
    body: { email?: string; code_challenge?: string; code_challenge_method?: string },
    redirectTo: string | null,
  ): Response {
    const user = [...this.users.values()].find((candidate) => candidate.email === body.email);
    let authCode: string | null = null;
    if (user !== undefined && body.code_challenge !== undefined) {
      this.counter += 1;
      authCode = `code-${String(this.counter)}`;
      this.pkceFlows.set(authCode, {
        userId: user.id,
        challenge: body.code_challenge,
        method: body.code_challenge_method ?? 'plain',
        used: false,
      });
    }
    this.recoveries.push({ email: body.email ?? '', redirectTo, authCode });
    // The same answer for every address: this endpoint must not say which exist.
    return json(200, {});
  }

  private exchangePkce(authCode: string, verifier: string): Response {
    const flow = this.pkceFlows.get(authCode);
    if (flow === undefined || flow.used) {
      return json(404, {
        code: 'flow_state_not_found',
        msg: 'invalid flow state, no valid flow state found',
      });
    }
    const digest =
      flow.method === 's256' ? createHash('sha256').update(verifier).digest('base64url') : verifier;
    if (digest !== flow.challenge) {
      return json(400, {
        code: 'bad_code_verifier',
        msg: 'code challenge does not match previously saved code verifier',
      });
    }
    flow.used = true;
    return json(200, this.sessionJson(this.openSession(flow.userId), 3600));
  }

  private updatePassword(jwt: string, password: string): Response {
    const sessionId = sessionIdFromJwt(jwt);
    const session = sessionId === null ? undefined : this.sessions.get(sessionId);
    if (session === undefined || session.revoked) {
      return json(401, { code: 'session_not_found', msg: 'Session not found' });
    }
    if (this.passwords.get(session.userId) === password) {
      return json(422, {
        code: 'same_password',
        msg: 'New password should be different from the old password.',
      });
    }
    if (password.length < 8) {
      return json(422, {
        code: 'weak_password',
        msg: 'Password should be at least 8 characters.',
        weak_password: { reasons: ['length'] },
      });
    }
    this.passwords.set(session.userId, password);
    // GoTrue's UpdatePassword: "log out user from all other sessions to
    // ensure reauthentication after password change".
    for (const other of this.sessions.values()) {
      if (other.userId === session.userId && other.id !== session.id) other.revoked = true;
    }
    return json(200, this.sessionJson(session, 3600).user);
  }

  private refresh(refreshToken: string): Response {
    const session = [...this.sessions.values()].find((s) => s.refreshToken === refreshToken);
    if (session === undefined || session.revoked) {
      return json(400, {
        code: 'refresh_token_not_found',
        error_code: 'refresh_token_not_found',
        msg: 'Invalid Refresh Token: Refresh Token Not Found',
      });
    }
    if (this.bannedUsers.has(session.userId)) {
      return json(403, { code: 'user_banned', error_code: 'user_banned', msg: 'User is banned' });
    }
    this.counter += 1;
    session.refreshToken = `refresh-${String(this.counter)}-${session.userId}`;
    return json(200, this.sessionJson(session, 3600));
  }

  private logout(jwt: string, scope: string): Response {
    const sessionId = sessionIdFromJwt(jwt);
    const caller = sessionId === null ? undefined : this.sessions.get(sessionId);
    if (caller === undefined || caller.revoked) {
      return json(401, { code: 'session_not_found', msg: 'Session not found' });
    }
    for (const session of this.sessions.values()) {
      if (session.userId !== caller.userId) continue;
      const isCaller = session.id === caller.id;
      if (scope === 'local' && isCaller) session.revoked = true;
      if (scope === 'global') session.revoked = true;
      if (scope === 'others' && !isCaller) session.revoked = true;
    }
    return new Response(null, { status: 204 });
  }

  private userJson(userId: string): Record<string, unknown> {
    const user = this.users.get(userId)!;
    const factors = this.factorsOf(userId);
    return {
      id: user.id,
      aud: 'authenticated',
      role: 'authenticated',
      email: user.email,
      app_metadata: {},
      user_metadata: {},
      created_at: '2026-09-01T00:00:00Z',
      // Supabase omits the key for an account with no factor.
      ...(factors.length > 0 ? { factors: factors.map(factorJson) } : {}),
    };
  }

  private sessionJson(session: ServerSession, expiresInSeconds: number): StoredSessionJson {
    const expiresAt = Math.floor(Date.now() / 1000) + expiresInSeconds;
    return {
      access_token: jwtFor(session.userId, session.id, expiresAt, session.aal),
      token_type: 'bearer',
      expires_in: expiresInSeconds,
      expires_at: expiresAt,
      refresh_token: session.refreshToken,
      user: this.userJson(session.userId),
    };
  }
}

function withoutSecret(factor: FakeFactor): Omit<FakeFactor, 'secret'> {
  const { secret: _secret, ...rest } = factor;
  return rest;
}

/** A factor as Supabase Auth's JSON has it: never the secret. */
function factorJson(factor: FakeFactor): Record<string, unknown> {
  return {
    id: factor.id,
    friendly_name: factor.friendlyName,
    factor_type: factor.factorType,
    status: factor.status,
    created_at: factor.createdAt,
    updated_at: factor.updatedAt,
  };
}
