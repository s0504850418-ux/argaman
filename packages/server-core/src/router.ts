import { API_ERROR_CODES } from '@argaman/shared-types';
import type {
  AuthAssuranceLevel,
  MfaRole,
  RequestContext,
  ResponseMeta,
} from '@argaman/shared-types';
import { type z } from 'zod';

import type { Database } from './database.ts';
import { buildRequestContext } from './context.ts';
import { DISPLAY_AS_HEADER, displayModeRefusal, resolveDisplayContext } from './impersonation.ts';
import { ApiError } from './errors.ts';
import { watchNotificationQueue } from './events.ts';
import { redact, success, toErrorResponse } from './http.ts';
import type { IdentityPort } from './identity.ts';
import { withIdempotency } from './idempotency.ts';
import type { MfaRouteAccess } from './mfa.ts';
import { RateLimitedError, consumeRateLimit, policyFor, subjectOf } from './rate-limit.ts';
import type { VerifiedCaller } from './session.ts';
import type { StoragePort } from './storage.ts';

/** Any RFC 4122 layout; the database decides whether the record exists. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The request pipeline.
 *
 * Everything that must happen before a handler sees a request happens here,
 * once, rather than being repeated in each handler where one could be
 * forgotten: identity resolution, tenant scoping, schema validation,
 * idempotency, and turning anything thrown into the standard envelope.
 *
 * Authorization is deliberately NOT here. It needs to know which record is
 * being touched and whether the caller owns it, which only the handler knows,
 * so each handler calls assertAuthorized itself — and the generated permission
 * suite is what proves none of them forgot.
 */

export interface RouteRequest {
  method: string;
  /** Path with the /api/v1 prefix already stripped. */
  path: string;
  query: URLSearchParams;
  body: unknown;
  headers: Headers;
}

export interface RouteResponse {
  status: number;
  body: unknown;
  /**
   * What the idempotency store keeps for replay, when it must differ from
   * `body`. The one use is a secret answered exactly once (DECISIONS.md §8's
   * initial password): the live answer carries it, the stored copy does not,
   * so a retried request replays the same response *without* the secret and
   * the `idempotency_keys` table never holds it. Absent — every other route —
   * the body itself is stored, byte for byte.
   */
  storedBody?: unknown;
  /**
   * Transport headers the runtime should copy onto the response.
   *
   * Only used where HTTP itself carries the meaning and the envelope cannot:
   * `Retry-After` on a throttled request. Everything a client branches on is
   * still the error code in the body.
   */
  headers?: Readonly<Record<string, string>>;
}

export interface HandlerArguments<TBody, TQuery> {
  context: RequestContext;
  database: Database;
  /**
   * The object store, when the deployment has one.
   *
   * Null in an environment configured without storage — a handler that needs
   * it says so rather than assuming, so a missing configuration is a clear
   * refusal instead of a crash.
   */
  storage: StoragePort | null;
  /**
   * The identity provider, when the deployment has one.
   *
   * Null in an environment with no adapter configured. A handler that needs it
   * calls `requireIdentity`, which refuses with `NOT_CONFIGURED` rather than
   * pretending an invitation was sent.
   */
  identity: IdentityPort | null;
  /**
   * The structured log, for a handler that has something to say about a
   * side effect that did not fail the request.
   *
   * The one legitimate use is a best-effort call to an external provider
   * whose failure is worth knowing and not worth failing the operation over —
   * locking a disabled account at the identity provider, say. Everything that
   * does fail the request still goes through the router's own error path,
   * which redacts and reports; this hook is for the cases that must not.
   */
  log: (entry: Record<string, unknown>) => void;
  body: TBody;
  query: TQuery;
  params: Readonly<Record<string, string>>;
  meta: ResponseMeta;
}

export interface RouteDefinition<TBody = unknown, TQuery = unknown> {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  /** Path pattern with :name segments, for example /tickets/:id/status. */
  pattern: string;
  bodySchema?: z.ZodType<TBody>;
  querySchema?: z.ZodType<TQuery>;
  /**
   * Requires an Idempotency-Key and replays the stored response on retry.
   * Set on anything that creates a financial or business-critical record.
   */
  idempotent?: boolean;
  /** How the route stands toward the second-factor rule (mfa.ts). Absent is the ordinary rule. */
  mfa?: MfaRouteAccess;
  handle: (args: HandlerArguments<TBody, TQuery>) => Promise<RouteResponse>;
}

export interface RouterOptions {
  database: Database;
  storage?: StoragePort;
  /** Supabase Auth admin operations. Absent in a deployment without them. */
  identity?: IdentityPort;
  /**
   * Verifies the bearer token and returns who it belongs to and the session it
   * was issued for, or null. The session is checked against `auth.sessions`
   * on every request (`session.ts`), so a signed-out device is refused on its
   * next call rather than when its token expires.
   */
  authenticate: (headers: Headers) => Promise<VerifiedCaller | null>;
  /**
   * The assurance level of the token `authenticate` has just verified (`aal`
   * claim; mfa.ts). Called only after it succeeded, on the same headers.
   * Absent, every request is `aal1` — which fails closed: an owner with a
   * factor is asked for it rather than let through.
   */
  assurance?: (headers: Headers) => Promise<AuthAssuranceLevel>;
  /** Roles this deployment requires to enrol a second factor (`mfaRequiredRolesFor`). */
  mfaRequiredRoles?: readonly MfaRole[];
  /**
   * Which deployment this is ('production', 'staging'...), for the display
   * mode's write gate (finding 20): production is read-only in display mode
   * except for demonstration customers. From configuration, never from the
   * client.
   */
  environment?: string;
  newRequestId: () => string;
  /** Structured logging sink. Never receives a raw body for an auth endpoint. */
  log?: (entry: Record<string, unknown>) => void;
  /**
   * Where an unexpected failure is reported, on top of being logged.
   *
   * A port rather than a Sentry import, for the same reason the database is a
   * port: `@argaman/server-core` runs under Deno in production and under Node
   * in the integration suite, and neither should have to carry the other's SDK.
   * It receives the same redacted entry the log does — nothing reaches a
   * third-party service that was not already fit for the project logs.
   */
  reportError?: (entry: Record<string, unknown>) => void;
  /**
   * Called once a request whose handler queued notification deliveries has
   * finished — after its transactions have committed (or rolled back), never
   * inside one — so the deployment can send them now instead of on the next
   * scheduled run (owner instruction, round 2a item 1, 2026-09-29).
   *
   * Only such a request, not every write: the signal is exact
   * (`watchNotificationQueue`, events.ts), so a request that told nobody
   * anything costs no dispatch, and a replayed idempotent request — whose
   * handler does not run — none either. It fires whatever the status: the
   * dispatcher only ever finds committed rows, so a request that failed after
   * its deliveries rolled back starts a run that finds nothing, and one that
   * failed after they committed has them sent.
   *
   * Must not throw and must not be awaited by the request: the response never
   * waits for a provider. Absent, delivery waits for the scheduled job, as it
   * always did.
   */
  notificationsQueued?: () => void;
  now?: () => Date;
}

interface CompiledRoute {
  definition: RouteDefinition<never, never>;
  segments: readonly string[];
}

export class Router {
  private readonly routes: CompiledRoute[] = [];

  constructor(private readonly options: RouterOptions) {}

  register<TBody, TQuery>(definition: RouteDefinition<TBody, TQuery>): this {
    this.routes.push({
      definition: definition as unknown as RouteDefinition<never, never>,
      segments: definition.pattern.split('/').filter((segment) => segment.length > 0),
    });
    return this;
  }

  async handle(request: RouteRequest): Promise<RouteResponse> {
    let queuedNotifications = false;
    try {
      return await this.respond(request, () => {
        queuedNotifications = true;
      });
    } finally {
      // Every transaction the handler opened has settled by now: `respond` has
      // returned or thrown. The hook only starts work in the background.
      if (queuedNotifications) {
        try {
          this.options.notificationsQueued?.();
        } catch (thrown) {
          this.options.log?.({
            level: 'error',
            at: 'notifications-queued',
            message: 'the immediate dispatch could not be started',
            cause: redact(serialiseCause(thrown)),
          });
        }
      }
    }
  }

  private async respond(request: RouteRequest, onQueued: () => void): Promise<RouteResponse> {
    const requestId = this.options.newRequestId();
    const meta: ResponseMeta = { request_id: requestId };
    // The handler's view of the database reports queued deliveries, when
    // somebody is listening; otherwise it is the database itself.
    const handlerDatabase =
      this.options.notificationsQueued === undefined
        ? this.options.database
        : watchNotificationQueue(this.options.database, onQueued);

    try {
      const match = this.match(request);
      if (match === null) {
        throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'הנתיב המבוקש לא נמצא.');
      }

      /*
       * Every path parameter on this API is a record's uuid. One that is not
       * cannot name a record, so it is "not found" — before it reaches a
       * query, where Postgres would refuse the cast and the caller would get a
       * 500 for a mistyped link (found on the simulated work day, 2026-09-25).
       */
      if (Object.values(match.params).some((value) => !UUID_PATTERN.test(value))) {
        throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'הרשומה המבוקשת לא נמצאה.');
      }

      const caller = await this.options.authenticate(request.headers);
      if (caller === null) {
        throw new ApiError(API_ERROR_CODES.UNAUTHENTICATED, 'נדרשת התחברות למערכת.');
      }

      const idempotencyKey = request.headers.get('Idempotency-Key');
      const { definition } = match;

      if (definition.idempotent === true && (idempotencyKey ?? '') === '') {
        throw new ApiError(API_ERROR_CODES.MISSING_IDEMPOTENCY_KEY, 'חסר מזהה ייחודי לבקשה.', {
          field: 'Idempotency-Key',
        });
      }

      const realContext = await buildRequestContext(this.options.database, {
        authUserId: caller.authUserId,
        sessionId: caller.sessionId,
        requestId,
        idempotencyKey: idempotencyKey === '' ? null : idempotencyKey,
        ...(this.options.now ? { now: this.options.now() } : {}),
        mfa: {
          assurance: (await this.options.assurance?.(request.headers)) ?? 'aal1',
          requiredRoles: this.options.mfaRequiredRoles ?? [],
          access: definition.mfa,
        },
      });

      /*
       * Display mode (finding 20): with the header on, every check from here
       * asks about the DISPLAYED user — and only an authenticated owner gets
       * that far (impersonation.ts refuses anyone else, which the forged-
       * header test pins). The rate limit below still charges the real
       * caller: the owner is the one acting.
       */
      const displayHeader = request.headers.get(DISPLAY_AS_HEADER);
      const context =
        displayHeader === null || displayHeader === ''
          ? realContext
          : await resolveDisplayContext(this.options.database, realContext, displayHeader);

      const displayRefusal = displayModeRefusal(context, {
        method: request.method,
        pattern: definition.pattern,
        environment: this.options.environment,
      });
      if (displayRefusal !== null) {
        throw new ApiError(API_ERROR_CODES.FORBIDDEN, displayRefusal);
      }

      /*
       * Throttling, after identity and before anything is done.
       *
       * After identity because the allowance belongs to an actor, and as early
       * as possible because a refused request should cost as little as
       * possible — the point of a limit is to stop work, not to do it and then
       * discard it.
       *
       * On an idempotent route, one step later: after the stored-response
       * lookup and before the key is claimed (`withIdempotency`'s
       * `beforeFirstRun`). A retry of a call that already succeeded is a
       * replay of a stored answer — nothing runs, nothing is created — and it
       * must not spend the allowance. A phone on a failing network that
       * resends one emergency call ten times has opened one call, and counting
       * it ten times would refuse the *next*, genuine one. The same placement
       * means a request the schema rejects never reaches the counter either.
       */
      const policy = policyFor(request.method, definition.pattern);
      const enforceLimit = async (): Promise<void> => {
        if (policy === null) return;
        const verdict = await consumeRateLimit(this.options.database, {
          policy,
          subject: subjectOf(realContext),
          now: context.now,
        });
        if (!verdict.allowed) {
          throw new RateLimitedError(verdict, policy);
        }
      };

      if (definition.idempotent !== true) await enforceLimit();

      const body = parse(definition.bodySchema, request.body, 'body');
      const query = parse(definition.querySchema, queryToObject(request.query), 'query');

      const run = async (): Promise<RouteResponse> =>
        definition.handle({
          context,
          database: handlerDatabase,
          storage: this.options.storage ?? null,
          identity: this.options.identity ?? null,
          log: (entry) => this.options.log?.(entry),
          body: body as never,
          query: query as never,
          params: match.params,
          meta,
        });

      if (definition.idempotent === true) {
        const result = await withIdempotency(
          this.options.database,
          context,
          {
            endpoint: `${request.method} ${definition.pattern}`,
            payload: request.body,
            beforeFirstRun: enforceLimit,
          },
          async () => {
            const response = await run();
            return {
              status: response.status,
              body: response.body,
              ...(response.storedBody !== undefined ? { storedBody: response.storedBody } : {}),
            };
          },
        );
        // A replayed response is reported as replayed. The body is byte for
        // byte what was stored for the first call — the whole answer, except
        // where the route stored a redacted copy (`storedBody`) — so the flag
        // rides on meta rather than changing what was stored.
        return {
          status: result.status,
          body: result.replayed ? withReplayFlag(result.body) : result.body,
        };
      }

      return await run();
    } catch (thrown) {
      const { body, status, log } = toErrorResponse(thrown, meta);
      const entry = {
        level: status >= 500 ? 'error' : 'warn',
        request_id: log.requestId,
        method: request.method,
        path: request.path,
        code: log.code,
        message: log.message,
        // Redacted: Doc 2 section 19.12 forbids credentials reaching a log,
        // and an error body is exactly where they would otherwise appear.
        cause: redact(serialiseCause(log.cause)),
      };
      this.options.log?.(entry);

      /*
       * Only a server-side fault is reported.
       *
       * A refused permission, a failed validation and a version conflict are
       * the system working; reporting them would bury the one entry that means
       * something in thousands that do not. The entry is the redacted one, so
       * nothing reaches the reporter that was not fit for the log.
       */
      if (status >= 500) this.options.reportError?.(entry);

      return thrown instanceof RateLimitedError
        ? { status, body, headers: { 'Retry-After': String(thrown.retryAfterSeconds) } }
        : { status, body };
    }
  }

  private match(
    request: RouteRequest,
  ): { definition: RouteDefinition<never, never>; params: Record<string, string> } | null {
    const requestSegments = request.path.split('/').filter((segment) => segment.length > 0);

    for (const route of this.routes) {
      if (route.definition.method !== request.method) continue;
      if (route.segments.length !== requestSegments.length) continue;

      const params: Record<string, string> = {};
      let matched = true;

      for (let index = 0; index < route.segments.length; index += 1) {
        const pattern = route.segments[index]!;
        const actual = requestSegments[index]!;
        if (pattern.startsWith(':')) {
          params[pattern.slice(1)] = decodeURIComponent(actual);
        } else if (pattern !== actual) {
          matched = false;
          break;
        }
      }

      if (matched) return { definition: route.definition, params };
    }

    return null;
  }
}

function parse<T>(schema: z.ZodType<T> | undefined, value: unknown, source: string): T | undefined {
  if (schema === undefined) return undefined;

  const result = schema.safeParse(value);
  if (result.success) return result.data;

  const issue = result.error.issues[0];
  throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, issue?.message ?? 'הבקשה אינה תקינה.', {
    ...(issue && issue.path.length > 0 ? { field: issue.path.join('.') } : {}),
    cause: `${source}: ${JSON.stringify(result.error.issues)}`,
  });
}

function queryToObject(query: URLSearchParams): Record<string, string> {
  const output: Record<string, string> = {};
  for (const [key, value] of query.entries()) output[key] = value;
  return output;
}

function serialiseCause(cause: unknown): unknown {
  if (cause instanceof Error) {
    return { name: cause.name, message: cause.message, stack: cause.stack };
  }
  return cause;
}

export { success };

/**
 * Marks a response as an idempotent replay.
 *
 * The stored body is not rewritten — it is what the original call produced and
 * must stay comparable — so the flag is added to the envelope's meta on the way
 * out.
 */
function withReplayFlag(body: unknown): unknown {
  if (typeof body !== 'object' || body === null) return body;
  const envelope = body as { meta?: Record<string, unknown> };
  return { ...envelope, meta: { ...(envelope.meta ?? {}), replayed: true } };
}
