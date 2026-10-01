// deno-lint-ignore-file no-explicit-any
import postgres from 'postgres';
import { createClient } from '@supabase/supabase-js';

import {
  JOB_NAMES,
  Router,
  allRoutes,
  assertLiveDeliveryInProduction,
  assuranceFromAccessToken,
  bearerTokenOf,
  corsHeadersFor,
  createDispatchKicker,
  deepHealth,
  dispatchNotifications,
  expoPushAdapter,
  inAppAdapter,
  mfaRequiredRolesFor,
  monthlyBillingDue,
  notifyBillingRunFailure,
  parseAllowedOrigins,
  parseNotificationDeliveryMode,
  rollVisitWindow,
  runMaintenance,
  runMonthlyBilling,
  sessionIdOfVerifiedToken,
  sweepSosReminders,
  withJobRun,
} from '@argaman/server-core';
import type {
  Database,
  NotificationAdapters,
  SignedUpload,
  SqlExecutor,
  StoragePort,
  VerifiedCaller,
} from '@argaman/server-core';
import { NOTIFICATION_CHANNELS, routePathFromFunctionPath } from '@argaman/shared-types';
import type { NotificationChannel } from '@argaman/shared-types';

import { supabaseIdentity } from './identity.ts';
import { sentryReporter } from './observability.ts';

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

/**
 * Supabase's Edge Runtime global. `waitUntil` keeps the isolate alive for
 * work that finishes after the response has gone — the immediate dispatch
 * below. Read through `typeof`, so a runtime without it still serves.
 */
declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void } | undefined;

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
const DIRECT_DATABASE_URL = requireEnv('SUPABASE_DB_URL');

/**
 * The same database through Supavisor in transaction mode, when the
 * deployment names the pooler host.
 *
 * Edge Functions run as many short-lived isolates, and each holds its own
 * small pool of direct connections. On 2026-09-23 that met the Staging
 * database's ceiling of 60 connections some four hundred times in an
 * afternoon of deploys, tests and a person using the screens — every one a
 * 500 with "remaining connection slots are reserved" (PERFORMANCE.md §2).
 * Through the pooler, an isolate's connections cost the database nothing:
 * Supavisor multiplexes them onto a fixed handful of server connections,
 * which is what a pooler is for.
 *
 * Only the host is configured (`ARGAMAN_DB_POOLER_HOST`, set by the deploy
 * workflow). The credentials, the database and the query string are the
 * direct URL's own, rewritten: Supavisor identifies the project by the user
 * name, `<user>.<project ref>`, and the ref is the first label of
 * `SUPABASE_URL`. Unset, the function connects directly, as it always did —
 * the local stack has no pooler.
 */
function throughPooler(directUrl: string, poolerHost: string | undefined): string {
  if (poolerHost === undefined || poolerHost === '') return directUrl;
  const projectHost = new URL(SUPABASE_URL).hostname;
  if (!projectHost.endsWith('.supabase.co')) return directUrl;
  const ref = projectHost.split('.')[0] ?? '';
  const url = new URL(directUrl);
  url.hostname = poolerHost;
  // 6543 is transaction mode; 5432 on the pooler is session mode, which
  // pins a server connection per client and would defeat the point.
  url.port = '6543';
  url.username = `${url.username}.${ref}`;
  return url.toString();
}

const DATABASE_URL = throughPooler(DIRECT_DATABASE_URL, Deno.env.get('ARGAMAN_DB_POOLER_HOST'));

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

/*
 * JSON parameters arrive already encoded, and stay that way.
 *
 * Every repository passes a json or jsonb value as `JSON.stringify(...)`, which
 * is what `pg` expects. postgres.js serialises a parameter of those types with
 * JSON.stringify once more, so the object became a JSON string scalar: the
 * first ticket opened on Staging failed `business_events_payload_is_object`
 * with a 500. A string is sent as the JSON text it already is; anything else is
 * still encoded, so a caller that hands over an object keeps working.
 */
const JSON_TYPE = {
  to: 3802,
  from: [114, 3802],
  serialize: (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value)),
  parse: (value: string) => JSON.parse(value) as unknown,
};

const sql = postgres(DATABASE_URL, {
  types: { date: ISO_DATE_TYPE, json: JSON_TYPE },
  // Edge Functions are short-lived and many can run at once, so each instance
  // holds a small pool rather than competing for the database's connection
  // budget — and, through the pooler, does not compete at all.
  max: 4,
  idle_timeout: 20,
  connect_timeout: 10,
  // Transaction-mode pooling cannot carry named prepared statements between
  // requests; the driver sends each query whole.
  prepare: false,
});

const database: Database = {
  query: async <TRow>(text: string, params: readonly unknown[] = []) =>
    (await sql.unsafe(text, params as any[])) as unknown as TRow[],
  // No `async` on either function: each returns the promise it is given, and
  // postgres commits when the one returned from the callback settles.
  transaction: <T>(work: (tx: SqlExecutor) => Promise<T>): Promise<T> =>
    sql.begin((tx: any) => {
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
 *
 * It also returns the session the token was issued for, and the router checks
 * that session against `auth.sessions` on every request
 * (`@argaman/server-core` `session.ts`). Today the auth server's own answer
 * already refuses a token whose session is gone; the router's check is what
 * keeps that true if verification here ever becomes local (Staging signs with
 * ES256, so `getClaims` could verify without the round trip). A token with no
 * `session_id` names no session that could be checked or revoked, so it is
 * refused: every token Supabase Auth issues to a person carries one.
 */
const authClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function authenticate(headers: Headers): Promise<VerifiedCaller | null> {
  const header = headers.get('Authorization');
  if (header === null || !header.startsWith('Bearer ')) return null;

  const token = header.slice('Bearer '.length).trim();
  if (token === '') return null;

  const { data, error } = await authClient.auth.getUser(token);
  if (error !== null || data.user === null) return null;

  // Read only after the auth server has accepted this exact token.
  const sessionId = sessionIdOfVerifiedToken(token);
  if (sessionId === null) return null;
  return { authUserId: data.user.id, sessionId };
}

/**
 * The second factor's level, from the token `authenticate` has just had
 * verified (Doc 2 §19.2; packages/server-core/src/mfa.ts).
 *
 * The router calls this only after `authenticate` succeeded on the same
 * headers, so the token it decodes is one Supabase Auth has accepted this
 * request; the `aal` claim is as trustworthy as the user id beside it.
 * Anything unreadable is `aal1`, which asks for the factor rather than
 * skipping it.
 */
function assurance(headers: Headers): Promise<'aal1' | 'aal2'> {
  const token = bearerTokenOf(headers);
  return Promise.resolve(token === null ? 'aal1' : assuranceFromAccessToken(token));
}

/**
 * Which roles must enrol a second factor here: `ARGAMAN_MFA_REQUIRED_ROLES`,
 * or by default management in production and nobody elsewhere. An owner who
 * has enrolled is held to the factor in every environment; this only decides
 * whether having none is allowed. Said once at start-up, with any entry that
 * is not an MFA role named rather than silently ignored.
 */
const MFA_REQUIRED = mfaRequiredRolesFor({
  environment: Deno.env.get('ARGAMAN_ENV'),
  configured: Deno.env.get('ARGAMAN_MFA_REQUIRED_ROLES'),
});
console.log(
  JSON.stringify({
    level: MFA_REQUIRED.ignored.length > 0 ? 'error' : 'info',
    at: 'startup',
    message: 'second-factor enrolment policy',
    mfa_required_roles: MFA_REQUIRED.roles,
    source: MFA_REQUIRED.source,
    ...(MFA_REQUIRED.ignored.length > 0 ? { ignored_entries: MFA_REQUIRED.ignored } : {}),
  }),
);

/**
 * Error reporting, when this environment has somewhere to report to.
 *
 * The DSN is a credential and lives in the project's own secrets, per
 * PRE_IMPLEMENTATION_CHECKLIST.md section 4 — so an environment without one
 * simply does not report, and says so once at start-up rather than failing.
 * Nothing about what is reported changes: the router decides which failures
 * are worth reporting and hands over an already-redacted entry.
 */
const SENTRY_DSN = Deno.env.get('SENTRY_DSN') ?? '';
const ENVIRONMENT = Deno.env.get('ARGAMAN_ENV') ?? 'unknown';
const RELEASE = Deno.env.get('ARGAMAN_RELEASE') ?? 'unversioned';

const reportError =
  SENTRY_DSN === ''
    ? null
    : sentryReporter({
        dsn: SENTRY_DSN,
        environment: ENVIRONMENT,
        release: RELEASE,
        onTransportError: (error) => {
          // The monitoring must never become the outage: a failed report is
          // one log line, not a failed request.
          console.error(
            JSON.stringify({ level: 'error', at: 'sentry.transport', error: String(error) }),
          );
        },
      });

if (reportError === null) {
  console.warn(
    JSON.stringify({
      level: 'warn',
      at: 'startup',
      message: 'SENTRY_DSN is not configured; failures are logged but not reported.',
    }),
  );
}

/**
 * Creating a person, and letting them back in.
 *
 * The same service-role client the object store uses, because both are things
 * only the server may do. No password crosses this boundary in either
 * direction: an invitation and a reset are both a link Supabase sends, and the
 * person chooses their own secret at the far end.
 */
const identity = supabaseIdentity({
  admin: storageClient,
  ...(Deno.env.get('ARGAMAN_AUTH_REDIRECT_URL')
    ? { redirectTo: Deno.env.get('ARGAMAN_AUTH_REDIRECT_URL')! }
    : {}),
});

const router = new Router({
  database,
  storage,
  identity,
  authenticate,
  assurance,
  mfaRequiredRoles: MFA_REQUIRED.roles,
  // Display mode (finding 20) is read-only in production; the router reads
  // the deployment from configuration, never from the client.
  environment: ENVIRONMENT,
  newRequestId: () => crypto.randomUUID(),
  log: (entry) => {
    // Structured, single-line, and already redacted by the router. Supabase
    // collects stdout into the project logs.
    console.log(JSON.stringify(entry));
  },
  ...(reportError === null ? {} : { reportError }),
  // A request that queued deliveries sends them now (dispatchSoon, below).
  notificationsQueued: () => dispatchSoon(),
});

for (const route of allRoutes) router.register(route);

/**
 * The channels this deployment can actually send on.
 *
 * In-app needs no provider: the row the inbox reads is the delivery itself.
 * Push goes through Expo's push service, whose FCM credential lives in the
 * Expo project and never here (DECISIONS.md section 9); the optional
 * EXPO_PUSH_ACCESS_TOKEN is Expo's own enhanced-security token, not FCM's.
 * A recipient with no registered handset fails and retries rather than being
 * recorded as sent to nobody. WhatsApp, SMS and e-mail still have no adapter,
 * because nothing in this repository holds a credential for any of them.
 * Registering a stub that pretended to send would be worse than sending
 * nothing: a message recorded as sent that nobody received is invisible, and
 * one left waiting is not.
 *
 * Adding a channel is adding one entry here. Nothing in the worker, the
 * schema or the business operations changes.
 *
 * NOTIFICATION_DELIVERY_MODE=sink (release gates item 25) sends every external
 * channel to the sink instead: what would have been sent is recorded in
 * `notification_sink` and nobody's phone or mailbox is touched. For Staging and
 * QA. Unset or `live` is the behaviour above; any other value fails closed to
 * `sink`. In sink mode the push adapter is not even constructed, so the
 * dispatcher's routing is not the only thing standing between a test and a
 * real handset.
 */
const DELIVERY_MODE = parseNotificationDeliveryMode(Deno.env.get('NOTIFICATION_DELIVERY_MODE'));
if (!DELIVERY_MODE.recognised) {
  console.warn(
    JSON.stringify({
      level: 'warn',
      at: 'startup',
      message: 'NOTIFICATION_DELIVERY_MODE is neither "live" nor "sink"; delivering to the sink.',
    }),
  );
}
// Refuses to boot rather than boot silent (night round 2026-09-28): sink is
// for Staging and QA, and the switch is a hand-set secret with no other
// guard against reaching Production by mistake.
assertLiveDeliveryInProduction({ environment: ENVIRONMENT, mode: DELIVERY_MODE.mode });

const notificationAdapters: NotificationAdapters =
  DELIVERY_MODE.mode === 'sink'
    ? { in_app: inAppAdapter }
    : {
        in_app: inAppAdapter,
        push: expoPushAdapter({ accessToken: Deno.env.get('EXPO_PUSH_ACCESS_TOKEN') ?? null }),
      };

/**
 * Sending as soon as something is queued (owner instruction, round 2a item 1,
 * 2026-09-29: a notification within seconds, not at the next five-minute run).
 *
 * The router calls `dispatchSoon` after a request whose handler queued
 * deliveries, once its transaction has committed (router.ts,
 * `notificationsQueued`). The run uses the same adapters and the same
 * delivery mode as the job below, so the sink switch and a test call's
 * routing hold here exactly as there. It records no job run and sweeps no
 * reminders: it is the job's second step brought forward, not the job. The
 * pg_cron call every five minutes stays, untouched, as the safety net — for a
 * kick lost with its isolate, a retry whose time has come, and the reminders.
 *
 * Kicks are coalesced (packages/server-core/src/notifications/dispatch-kicker.ts):
 * one run in flight per isolate and at most one queued behind it. The response
 * never waits; the run is handed to EdgeRuntime.waitUntil, which keeps the
 * isolate alive until the sends are done, and is fire-and-forget where that
 * does not exist.
 */
const dispatchKicker = createDispatchKicker(
  async () => {
    const summary = await dispatchNotifications(database, {
      adapters: notificationAdapters,
      mode: DELIVERY_MODE.mode,
    });
    if (summary.attempted === 0 && summary.released === 0) return;
    const entry = {
      level: summary.exhausted > 0 ? 'error' : 'info',
      at: 'dispatch.immediate',
      ...summary,
    };
    console.log(JSON.stringify(entry));
    // As the job does: messages nobody will ever receive belong in front of
    // a person.
    if (summary.exhausted > 0) reportError?.(entry);
  },
  {
    onError: (error) => {
      const entry = {
        level: 'error',
        at: 'dispatch.immediate',
        message: 'the immediate dispatch failed; the scheduled job will retry',
        error: error instanceof Error ? error.message : String(error),
      };
      console.error(JSON.stringify(entry));
      reportError?.(entry);
    },
  },
);

function dispatchSoon(): void {
  const pending = dispatchKicker.kick();
  if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(pending);
}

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
const MAINTENANCE_PATH = '/jobs/maintenance';
/** The monthly billing run (owner approval 2026-10-01, finding 3א). */
const BILLING_PATH = '/jobs/billing/monthly';
/*
 * The platform credentials a scheduler or the deploy pipeline may present.
 *
 * On a project with the new API keys the runtime's SUPABASE_SERVICE_ROLE_KEY
 * is the `sb_secret_...` key, not the legacy JWT, and every secret key is also
 * listed in SUPABASE_SECRET_KEYS. The legacy service_role JWT matches neither,
 * which is why the readiness gate answered 403. Secret keys are not JWTs, so
 * they travel on the `apikey` header (the gateway rejects a non-JWT bearer); a
 * bearer is still read for callers that send one.
 */
const PLATFORM_KEYS: readonly string[] = (() => {
  const keys = new Set<string>([requireEnv('SUPABASE_SERVICE_ROLE_KEY')]);
  const listed = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (listed !== undefined && listed !== '') {
    try {
      for (const value of Object.values(JSON.parse(listed) as Record<string, unknown>)) {
        if (typeof value === 'string' && value !== '') keys.add(value);
      }
    } catch {
      console.error(
        JSON.stringify({
          level: 'error',
          at: 'startup',
          message: 'SUPABASE_SECRET_KEYS is not JSON.',
        }),
      );
    }
  }
  return [...keys];
})();

function sameSecret(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i += 1) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

/*
 * The jobs key: generated inside the database by migration 20260923100000,
 * kept in Vault, presented by pg_cron and read back here to verify it. No
 * person copies it anywhere. Cached briefly so a run every five minutes does
 * not decrypt a secret on every request; a miss re-reads, so a rotated key is
 * accepted on its first use.
 */
const JOBS_KEY_TTL_MS = 300_000;
let jobsKeyCache: { value: string | null; readAt: number } = { value: null, readAt: 0 };

async function jobsKeyFromVault(): Promise<string | null> {
  if (Date.now() - jobsKeyCache.readAt < JOBS_KEY_TTL_MS) return jobsKeyCache.value;
  try {
    const rows = await database.query<{ decrypted_secret: string }>(
      `select decrypted_secret from vault.decrypted_secrets where name = 'argaman_jobs_key'`,
    );
    jobsKeyCache = { value: rows[0]?.decrypted_secret ?? null, readAt: Date.now() };
  } catch (error) {
    // No Vault (a local stack), or no grant: the platform keys still work.
    console.warn(
      JSON.stringify({
        level: 'warn',
        at: 'jobs-key',
        message: 'vault is not readable',
        error: String(error),
      }),
    );
    jobsKeyCache = { value: null, readAt: Date.now() };
  }
  return jobsKeyCache.value;
}

async function isScheduler(request: Request): Promise<boolean> {
  const header = request.headers.get('Authorization') ?? '';
  const bearer = header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
  const apikey = (request.headers.get('apikey') ?? '').trim();
  const presented = [apikey, bearer].filter((token) => token !== '');
  if (presented.length === 0) return false;

  if (presented.some((token) => PLATFORM_KEYS.some((key) => sameSecret(token, key)))) return true;

  const jobsKey = await jobsKeyFromVault();
  if (jobsKey !== null && presented.some((token) => sameSecret(token, jobsKey))) return true;

  // A key that was rotated since the cache was filled: one re-read, then no.
  jobsKeyCache = { value: null, readAt: 0 };
  const fresh = await jobsKeyFromVault();
  return fresh !== null && presented.some((token) => sameSecret(token, fresh));
}

/*
 * The key an uptime monitor presents to `/health/deep`: generated by
 * migration 20260927460100, kept in Vault, unlocking the health report and
 * nothing else — so the one credential handed to a third party can neither
 * run a job nor read a record. Cached like the jobs key.
 */
let monitorKeyCache: { value: string | null; readAt: number } = { value: null, readAt: 0 };

async function monitorKeyFromVault(): Promise<string | null> {
  if (Date.now() - monitorKeyCache.readAt < JOBS_KEY_TTL_MS) return monitorKeyCache.value;
  try {
    const rows = await database.query<{ decrypted_secret: string }>(
      `select decrypted_secret from vault.decrypted_secrets where name = 'argaman_monitor_key'`,
    );
    monitorKeyCache = { value: rows[0]?.decrypted_secret ?? null, readAt: Date.now() };
  } catch {
    monitorKeyCache = { value: null, readAt: Date.now() };
  }
  return monitorKeyCache.value;
}

async function isMonitor(request: Request): Promise<boolean> {
  const header = request.headers.get('Authorization') ?? '';
  const bearer = header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
  if (bearer !== '') {
    const key = await monitorKeyFromVault();
    if (key !== null && sameSecret(bearer, key)) return true;
  }
  return isScheduler(request);
}

const HEALTH_DEEP_PATH = '/health/deep';
/** A monitor polling every minute costs one report per half minute per isolate, at most. */
const DEEP_HEALTH_CACHE_MS = 30_000;
let deepHealthCache: { status: number; body: unknown; at: number } | null = null;

/*
 * Browser origins allowed to read responses: none unless ALLOWED_ORIGIN names
 * them, and never a wildcard (packages/server-core/src/cors.ts). No browser
 * calls this API today; the web app calls it from its server.
 */
const ALLOWED_ORIGINS = parseAllowedOrigins(Deno.env.get('ALLOWED_ORIGIN'));

Deno.serve(async (request: Request): Promise<Response> => {
  const response = await handle(request);
  for (const [name, value] of Object.entries(
    corsHeadersFor(request.headers.get('Origin'), ALLOWED_ORIGINS),
  )) {
    response.headers.set(name, value);
  }
  return response;
});

async function handle(request: Request): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204 });
  }

  const url = new URL(request.url);
  // Supabase delivers a request for `<project>/functions/v1/api/me` with the
  // pathname `/api/me`: the function name stays, `/functions/v1` does not. The
  // shared rule strips the function name, the optional `/v1` and a forwarded
  // `/functions/v1`, whole segments only (packages/shared-types api-path.ts).
  const path = routePathFromFunctionPath(url.pathname);

  /*
   * Liveness, unauthenticated and deliberately trivial.
   *
   * It touches nothing: an uptime check that queries the database turns a
   * public endpoint into an unauthenticated way to make the database work, and
   * a health check that fails when the database is slow tells a monitor to
   * restart the one component that was fine. Readiness, below, is the check
   * that asks harder questions, and it is not public.
   */
  if (path === '/health') {
    return json(200, {
      success: true,
      data: { status: 'ok', environment: ENVIRONMENT, release: RELEASE },
      meta: {},
    });
  }

  /*
   * Readiness: can this deployment actually serve a request.
   *
   * Behind the service-role token because it reports on the database and on
   * whether the object store is configured, which is a map of the deployment
   * rather than a status anybody may ask for. Used by the deploy pipeline as a
   * gate and by the operator after a migration.
   */
  if (path === '/ready') {
    if (!(await isScheduler(request))) return notPermitted();

    try {
      await database.query('select 1 as ok');
      return json(200, {
        success: true,
        data: {
          status: 'ready',
          database: 'ok',
          storage: 'configured',
          error_reporting: reportError === null ? 'not_configured' : 'configured',
          notification_channels: Object.keys(notificationAdapters),
          notification_delivery_mode: DELIVERY_MODE.mode,
          environment: ENVIRONMENT,
          release: RELEASE,
        },
        meta: { request_id: crypto.randomUUID() },
      });
    } catch (error) {
      console.error(JSON.stringify({ level: 'error', at: 'ready', error: String(error) }));
      return json(503, {
        success: false,
        error: { code: 'NOT_CONFIGURED', message: 'המערכת אינה זמינה כרגע.' },
        meta: { request_id: crypto.randomUUID() },
      });
    }
  }

  /*
   * The deep check: is the system doing its work, not only answering
   * (packages/server-core/src/health.ts) — database, newest migration, each
   * scheduled job's last success against its schedule, failed and stuck
   * notification deliveries. Counts, times and job names only.
   *
   * 200 when every check passes, 503 with the reasons in `problems` when not:
   * the HTTP status is what an uptime monitor alerts on. Behind the monitor
   * key (or the jobs or platform keys), and cached briefly so polling is cheap.
   */
  if (path === HEALTH_DEEP_PATH) {
    if (!(await isMonitor(request))) return notPermitted();
    if (deepHealthCache !== null && Date.now() - deepHealthCache.at < DEEP_HEALTH_CACHE_MS) {
      return json(deepHealthCache.status, deepHealthCache.body);
    }
    try {
      // In sink mode every external channel has somewhere to go — the sink —
      // whether or not it has an adapter, so a backlog on any of them is one.
      const report = await deepHealth(database, {
        channels:
          DELIVERY_MODE.mode === 'sink'
            ? [...NOTIFICATION_CHANNELS]
            : (Object.keys(notificationAdapters) as NotificationChannel[]),
      });
      const status = report.status === 'ok' ? 200 : 503;
      const body = {
        success: true,
        data: {
          ...report,
          notification_delivery_mode: DELIVERY_MODE.mode,
          environment: ENVIRONMENT,
          release: RELEASE,
        },
        meta: {},
      };
      deepHealthCache = { status, body, at: Date.now() };
      return json(status, body);
    } catch (error) {
      console.error(JSON.stringify({ level: 'error', at: 'health.deep', error: String(error) }));
      return json(503, {
        success: false,
        error: { code: 'NOT_CONFIGURED', message: 'המערכת אינה זמינה כרגע.' },
        meta: { request_id: crypto.randomUUID() },
      });
    }
  }

  if (path === JOB_PATH || path === MAINTENANCE_PATH || path === BILLING_PATH) {
    if (request.method !== 'POST')
      return json(405, {
        success: false,
        error: { code: 'NOT_FOUND', message: 'לא נמצא.' },
        meta: {},
      });
    if (!(await isScheduler(request))) return notPermitted();

    /*
     * Every run is recorded, whichever way it ends.
     *
     * A summary on stdout is visible while somebody is watching stdout. The
     * question an operator has the next morning — did this run at all last
     * night — cannot be answered by an absence of log lines, because a quiet
     * working night looks the same. `job_runs` answers it, and a crash leaves
     * a row that never finished, which is the signal.
     *
     * Two steps per call, each its own run. The five-minute call sweeps the
     * SOS reminders first, so the deliveries it queues go out in the same
     * dispatch; the daily call rolls the visit window before pruning.
     */
    const now = new Date();
    const steps: { name: string; outcome: Awaited<ReturnType<typeof withJobRun>> }[] = [];

    if (path === BILLING_PATH && !monthlyBillingDue(now)) {
      // Two cron entries cover winter and summer (03:00 and 04:00 UTC on the
      // first, 20261001120000); the one that does not read 06:00 in Jerusalem
      // answers here, recording no run.
      return json(200, {
        success: true,
        data: { billing: { skipped: 'outside_billing_hour' } },
        meta: { request_id: crypto.randomUUID() },
      });
    }

    if (path === BILLING_PATH) {
      steps.push({
        name: JOB_NAMES.BILLING_MONTHLY,
        outcome: await withJobRun(database, { jobName: JOB_NAMES.BILLING_MONTHLY, now }, () =>
          runMonthlyBilling(database, { now }),
        ),
      });
    } else if (path === JOB_PATH) {
      steps.push({
        name: JOB_NAMES.SOS_REMINDERS,
        outcome: await withJobRun(database, { jobName: JOB_NAMES.SOS_REMINDERS, now }, () =>
          sweepSosReminders(database, { now }),
        ),
      });
      steps.push({
        name: JOB_NAMES.NOTIFICATION_DISPATCH,
        outcome: await withJobRun(
          database,
          { jobName: JOB_NAMES.NOTIFICATION_DISPATCH, now },
          async () => ({
            ...(await dispatchNotifications(database, {
              adapters: notificationAdapters,
              mode: DELIVERY_MODE.mode,
            })),
          }),
        ),
      });
    } else {
      steps.push({
        name: JOB_NAMES.VISIT_ROLL,
        outcome: await withJobRun(database, { jobName: JOB_NAMES.VISIT_ROLL, now }, async () => {
          const rolled = await rollVisitWindow(database, { now });
          // Counts only: a per-site list is detail the row does not need.
          return {
            from: rolled.from,
            to: rolled.to,
            sites: rolled.sites,
            visits_created: rolled.visits_created,
          };
        }),
      });
      steps.push({
        name: JOB_NAMES.MAINTENANCE,
        outcome: await withJobRun(database, { jobName: JOB_NAMES.MAINTENANCE, now }, () =>
          runMaintenance(database, { now }),
        ),
      });
    }

    let failed = false;
    const data: Record<string, unknown> = {};
    for (const step of steps) {
      const entry = {
        level: step.outcome.status === 'failed' ? 'error' : 'info',
        job: step.name,
        run_id: step.outcome.runId,
        status: step.outcome.status,
        ...(step.outcome.result ?? {}),
        ...(step.outcome.failureReason === null
          ? {}
          : { failure_reason: step.outcome.failureReason }),
      };
      console.log(JSON.stringify(entry));

      // A job that failed, and a run that gave up on messages nobody will ever
      // receive, both belong in front of a person rather than in a log nobody
      // reads.
      const exhausted = Number(
        (step.outcome.result as { exhausted?: number } | null)?.exhausted ?? 0,
      );
      if (step.outcome.status === 'failed' || exhausted > 0) reportError?.(entry);

      if (step.outcome.status === 'failed') failed = true;
      data[step.name] = {
        run_id: step.outcome.runId,
        status: step.outcome.status,
        ...(step.outcome.result ?? {}),
      };
    }

    // The owner asked to hear that a billing run failed, not to find out
    // (finding 3א). Best effort: failing to tell must not mask the status.
    if (path === BILLING_PATH && failed) {
      try {
        await notifyBillingRunFailure(database, { now });
      } catch (notifyError) {
        console.error(
          JSON.stringify({
            level: 'error',
            at: 'billing.notify_failure',
            error: String(notifyError),
          }),
        );
      }
    }

    const requestId = steps[steps.length - 1]?.outcome.runId ?? crypto.randomUUID();
    return failed
      ? json(500, {
          success: false,
          error: { code: 'INTERNAL_ERROR', message: 'אירעה שגיאה. נסו שוב מאוחר יותר.' },
          meta: { request_id: requestId },
        })
      : json(200, { success: true, data, meta: { request_id: requestId } });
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

  // The router asks for a transport header only where HTTP carries meaning the
  // envelope cannot: Retry-After on a throttled request.
  return json(response.status, response.body, response.headers);
}

function json(status: number, body: unknown, extra?: Readonly<Record<string, string>>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...(extra ?? {}),
    },
  });
}

function notPermitted(): Response {
  return json(403, {
    success: false,
    error: { code: 'ROLE_NOT_PERMITTED', message: 'אין לך הרשאה לבצע פעולה זו.' },
    meta: { request_id: crypto.randomUUID() },
  });
}
