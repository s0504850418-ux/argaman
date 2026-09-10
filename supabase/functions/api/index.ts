// deno-lint-ignore-file no-explicit-any
import postgres from 'postgres';
import { createClient } from '@supabase/supabase-js';

import { Router, allRoutes, dispatchNotifications, inAppAdapter } from '@argaman/server-core';
import type {
  Database,
  NotificationAdapters,
  SignedUpload,
  SqlExecutor,
  StoragePort,
} from '@argaman/server-core';

/**
 * The /api/v1 surface, running on Supabase Edge Functions.
 *
 * This file is deliberately thin. Everything that decides anything — routing,
 * identity resolution, the permission matrix, the state machines, the
 * transactions and the audit trail — lives in @argaman/server-core, which is
 * plain TypeScript with no Deno dependency. That is what lets the integration
 * suite exercise the same code under Node against a real database, instead of
 * testing a reimplementation of it.
 *
 * What is here and nowhere else: the Deno database driver, JWT verification
 * against Supabase Auth, and the HTTP plumbing.
 */

declare const Deno: {
  env: { get(key: string): string | undefined };
  serve(handler: (request: Request) => Promise<Response>): void;
};

function requireEnv(name: string): string {
  const value = Deno.env.get(name);
  if (value === undefined || value === '') {
    throw new Error(`Missing required environment variable ${name}.`);
  }
  return value;
}

const SUPABASE_URL = requireEnv('SUPABASE_URL');
const SUPABASE_ANON_KEY = requireEnv('SUPABASE_ANON_KEY');
/**
 * The service role connection. It bypasses RLS, which is exactly why every
 * handler performs its own authorization check first: RLS is the second layer,
 * and this path deliberately steps around it to do work no client could.
 */
const DATABASE_URL = requireEnv('SUPABASE_DB_URL');

/*
 * A DATE is a business date, and it stays a string.
 *
 * Both drivers parse a `date` column into a JavaScript Date by default, which
 * attaches a time and a timezone to a value that has neither. The damage is
 * not cosmetic: an IsoDate is what the cancellation windows and the visit
 * generator are written against, and they read it by splitting on the dash.
 * Handing them a Date is a runtime failure at the exact moment a customer
 * tries to cancel.
 *
 * Overridden here rather than converted per query, because per query is one
 * place per query to forget.
 */
const ISO_DATE_TYPE = {
  to: 1082,
  from: [1082],
  serialize: (value: unknown) => value,
  parse: (value: string) => value,
};

const sql = postgres(DATABASE_URL, {
  types: { date: ISO_DATE_TYPE },
  // Edge Functions are short-lived and many can run at once, so each instance
  // holds a small pool rather than competing for the database's connection
  // budget.
  max: 4,
  idle_timeout: 20,
  connect_timeout: 10,
  prepare: false,
});

const database: Database = {
  query: async <TRow>(text: string, params: readonly unknown[] = []) =>
    (await sql.unsafe(text, params as any[])) as unknown as TRow[],
  transaction: async <T>(work: (tx: SqlExecutor) => Promise<T>): Promise<T> =>
    sql.begin(async (tx: any) => {
      const executor: SqlExecutor = {
        query: async <TRow>(text: string, params: readonly unknown[] = []) =>
          (await tx.unsafe(text, params as any[])) as unknown as TRow[],
      };
      return work(executor);
    }) as Promise<T>,
};

/**
 * The object store.
 *
 * Signed with the service role, because that is the whole point: the device
 * never holds a credential that lets it write to the bucket. It receives a URL
 * for one key, valid for a few minutes, issued only after the API layer has
 * checked the permission matrix for the ticket the object belongs to.
 *
 * Supabase injects SUPABASE_SERVICE_ROLE_KEY into the Edge Functions runtime.
 * It must never appear anywhere else — not in a NEXT_PUBLIC_ or EXPO_PUBLIC_
 * variable, and not in any bundle (PRE_IMPLEMENTATION_CHECKLIST.md section 4).
 */
const storageClient = createClient(SUPABASE_URL, requireEnv('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
});

const storage: StoragePort = {
  createSignedUploadUrl: async (
    bucket: string,
    key: string,
    _contentType: string,
  ): Promise<SignedUpload> => {
    const { data, error } = await storageClient.storage.from(bucket).createSignedUploadUrl(key);
    if (error !== null || data === null) {
      throw new Error(`could not sign an upload for ${key}: ${error?.message ?? 'no data'}`);
    }
    return { url: data.signedUrl, token: data.token };
  },

  createSignedDownloadUrl: async (
    bucket: string,
    key: string,
    expiresInSeconds: number,
  ): Promise<string> => {
    const { data, error } = await storageClient.storage
      .from(bucket)
      .createSignedUrl(key, expiresInSeconds);
    if (error !== null || data === null) {
      throw new Error(`could not sign a download for ${key}: ${error?.message ?? 'no data'}`);
    }
    return data.signedUrl;
  },

  readObject: async (bucket: string, key: string): Promise<Uint8Array> => {
    const { data, error } = await storageClient.storage.from(bucket).download(key);
    if (error !== null || data === null) {
      throw new Error(`could not read ${key}: ${error?.message ?? 'no data'}`);
    }
    return new Uint8Array(await data.arrayBuffer());
  },
};

/**
 * Verifies the bearer token against Supabase Auth.
 *
 * Decoding the token locally would be faster, but it would also accept a token
 * that has been revoked — and revoking access the moment an employee leaves is
 * a stated requirement, not a nicety. Asking the auth server is what makes
 * "rejected on their next request" true.
 */
const authClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function authenticate(headers: Headers): Promise<string | null> {
  const header = headers.get('Authorization');
  if (header === null || !header.startsWith('Bearer ')) return null;

  const token = header.slice('Bearer '.length).trim();
  if (token === '') return null;

  const { data, error } = await authClient.auth.getUser(token);
  if (error !== null || data.user === null) return null;
  return data.user.id;
}

const router = new Router({
  database,
  storage,
  authenticate,
  newRequestId: () => crypto.randomUUID(),
  log: (entry) => {
    // Structured, single-line, and already redacted by the router. Supabase
    // collects stdout into the project logs.
    console.log(JSON.stringify(entry));
  },
});

for (const route of allRoutes) router.register(route);

/**
 * The channels this deployment can actually send on.
 *
 * Only in-app, which needs no provider: the row the inbox reads is the
 * delivery itself. WhatsApp, push, SMS and email have adapters' worth of
 * shape in @argaman/server-core and no adapter here, because nothing in this
 * repository holds a credential for any of them — see the notification
 * blockers in docs/IMPLEMENTATION_PLAN.md. Registering a stub that pretended
 * to send would be worse than sending nothing: a message recorded as sent
 * that nobody received is invisible, and one left waiting is not.
 *
 * Adding a channel is adding one entry here. Nothing in the worker, the
 * schema or the business operations changes.
 */
const notificationAdapters: NotificationAdapters = { in_app: inAppAdapter };

/**
 * The delivery job (Doc 2 section 11: sending notifications and retries).
 *
 * Not an API endpoint and not in the permission matrix, because it is not a
 * business action any person takes: nobody flushes a queue by hand, and giving
 * a role permission to do so would be inventing a permission the documents
 * do not describe. It authenticates as the platform rather than as a person,
 * which is what a scheduled invocation has.
 */
const JOB_PATH = '/jobs/notifications/dispatch';
const SERVICE_ROLE_KEY = requireEnv('SUPABASE_SERVICE_ROLE_KEY');

function isScheduler(request: Request): boolean {
  const header = request.headers.get('Authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
  return token.length === SERVICE_ROLE_KEY.length && token === SERVICE_ROLE_KEY;
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': Deno.env.get('ALLOWED_ORIGIN') ?? '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, idempotency-key',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS',
  'Access-Control-Max-Age': '86400',
};

const API_PREFIX = '/api/v1';

Deno.serve(async (request: Request): Promise<Response> => {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const url = new URL(request.url);
  // Supabase routes to this function by name, so the invocation path may be
  // prefixed with /functions/v1/api. Both shapes are normalised to the
  // versioned API path the router knows about.
  const path = url.pathname
    .replace(/^\/functions\/v1\/api/, '')
    .replace(new RegExp(`^${API_PREFIX}`), '');

  if (path === JOB_PATH) {
    if (request.method !== 'POST')
      return json(405, {
        success: false,
        error: { code: 'NOT_FOUND', message: 'לא נמצא.' },
        meta: {},
      });
    if (!isScheduler(request)) {
      return json(403, {
        success: false,
        error: { code: 'ROLE_NOT_PERMITTED', message: 'אין לך הרשאה לבצע פעולה זו.' },
        meta: { request_id: crypto.randomUUID() },
      });
    }

    const summary = await dispatchNotifications(database, { adapters: notificationAdapters });
    // Logged as well as returned: section 19.12 asks that notification
    // failures be visible to the team rather than only to whoever called.
    console.log(JSON.stringify({ job: 'notifications.dispatch', ...summary }));
    return json(200, { success: true, data: summary, meta: { request_id: crypto.randomUUID() } });
  }

  let body: unknown = undefined;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const raw = await request.text();
    if (raw !== '') {
      try {
        body = JSON.parse(raw);
      } catch {
        return json(400, {
          success: false,
          error: { code: 'VALIDATION_FAILED', message: 'גוף הבקשה אינו JSON תקין.' },
          meta: { request_id: crypto.randomUUID() },
        });
      }
    }
  }

  const response = await router.handle({
    method: request.method,
    path: path === '' ? '/' : path,
    query: url.searchParams,
    body,
    headers: request.headers,
  });

  return json(response.status, response.body);
});

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
  });
}
