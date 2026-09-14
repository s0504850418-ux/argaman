/**
 * A small, honest model of the Supabase Auth (GoTrue) server, for the real
 * supabase-js client to talk to in Node.
 *
 * It implements only the two endpoints the session tests exercise, and each
 * one does what Supabase documents it to do:
 *
 *   * `POST /auth/v1/token?grant_type=refresh_token` — rotates a live refresh
 *     token into a new session, and refuses a revoked or unknown one with a
 *     400 `refresh_token_not_found`.
 *   * `POST /auth/v1/logout?scope=…` — `local` revokes the calling session,
 *     `global` revokes every session of the calling user, `others` every one
 *     but the caller's.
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

import { createClient } from '@supabase/supabase-js';

import {
  authStorageKeyFor,
  mobileAuthOptions,
} from '../../packages/mobile-core/src/auth-restore.ts';
import type { KeyValueStore } from '../../packages/mobile-core/src/chunked-storage.ts';

export interface FakeUser {
  id: string;
  email: string;
}

interface ServerSession {
  id: string;
  userId: string;
  refreshToken: string;
  revoked: boolean;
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
export function appSupabaseClient(storage: KeyValueStore, server: FakeGoTrue) {
  return createClient(FAKE_SUPABASE_URL, FAKE_ANON_KEY, {
    auth: { ...mobileAuthOptions(storage, FAKE_STORAGE_KEY), autoRefreshToken: false },
    global: { fetch: server.fetch },
    realtime: { transport: UNUSED_REALTIME_TRANSPORT },
  });
}

function base64url(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}

function jwtFor(userId: string, sessionId: string, exp: number): string {
  const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64url(
    JSON.stringify({ sub: userId, session_id: sessionId, exp, role: 'authenticated' }),
  );
  return `${header}.${payload}.unsigned`;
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
    headers: { 'Content-Type': 'application/json' },
  });
}

export class FakeGoTrue {
  online = true;
  outage = false;
  readonly requests: RecordedRequest[] = [];

  private readonly users = new Map<string, FakeUser>();
  private readonly sessions = new Map<string, ServerSession>();
  private readonly bannedUsers = new Set<string>();
  private counter = 0;

  /** Signs a user in on "a device", returning what supabase-js would persist. */
  signIn(user: FakeUser, options: { expiresInSeconds?: number } = {}): StoredSessionJson {
    this.users.set(user.id, user);
    this.counter += 1;
    const session: ServerSession = {
      id: `session-${String(this.counter)}`,
      userId: user.id,
      refreshToken: `refresh-${String(this.counter)}-${user.id}`,
      revoked: false,
    };
    this.sessions.set(session.id, session);
    return this.sessionJson(session, options.expiresInSeconds ?? 3600);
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

  readonly fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
    const method = (init?.method ?? 'GET').toUpperCase();
    this.requests.push({ method, path: url.pathname, scope: url.searchParams.get('scope') });

    if (!this.online) return Promise.reject(new TypeError('Network request failed'));
    if (this.outage) return Promise.resolve(json(503, { msg: 'Service Unavailable' }));

    if (method === 'POST' && url.pathname === '/auth/v1/token') {
      const raw = typeof init?.body === 'string' ? init.body : '{}';
      const body = JSON.parse(raw) as { refresh_token?: string };
      return Promise.resolve(this.refresh(body.refresh_token ?? ''));
    }

    if (method === 'POST' && url.pathname === '/auth/v1/logout') {
      const headers = new Headers(init?.headers);
      const jwt = (headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
      return Promise.resolve(this.logout(jwt, url.searchParams.get('scope') ?? 'global'));
    }

    return Promise.resolve(json(404, { msg: `not modelled: ${method} ${url.pathname}` }));
  };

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

  private sessionJson(session: ServerSession, expiresInSeconds: number): StoredSessionJson {
    const user = this.users.get(session.userId)!;
    const expiresAt = Math.floor(Date.now() / 1000) + expiresInSeconds;
    return {
      access_token: jwtFor(session.userId, session.id, expiresAt),
      token_type: 'bearer',
      expires_in: expiresInSeconds,
      expires_at: expiresAt,
      refresh_token: session.refreshToken,
      user: {
        id: user.id,
        aud: 'authenticated',
        role: 'authenticated',
        email: user.email,
        app_metadata: {},
        user_metadata: {},
        created_at: '2026-09-01T00:00:00Z',
      },
    };
  }
}
