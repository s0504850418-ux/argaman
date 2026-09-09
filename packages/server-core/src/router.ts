import { API_ERROR_CODES } from '@argaman/shared-types';
import type { RequestContext, ResponseMeta } from '@argaman/shared-types';
import { type z } from 'zod';

import type { Database } from './database.ts';
import { buildRequestContext } from './context.ts';
import { ApiError } from './errors.ts';
import { redact, success, toErrorResponse } from './http.ts';
import { withIdempotency } from './idempotency.ts';
import type { StoragePort } from './storage.ts';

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
  handle: (args: HandlerArguments<TBody, TQuery>) => Promise<RouteResponse>;
}

export interface RouterOptions {
  database: Database;
  storage?: StoragePort;
  /** Verifies the bearer token and returns the auth user id, or null. */
  authenticate: (headers: Headers) => Promise<string | null>;
  newRequestId: () => string;
  /** Structured logging sink. Never receives a raw body for an auth endpoint. */
  log?: (entry: Record<string, unknown>) => void;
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
    const requestId = this.options.newRequestId();
    const meta: ResponseMeta = { request_id: requestId };

    try {
      const match = this.match(request);
      if (match === null) {
        throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'הנתיב המבוקש לא נמצא.');
      }

      const authUserId = await this.options.authenticate(request.headers);
      if (authUserId === null) {
        throw new ApiError(API_ERROR_CODES.UNAUTHENTICATED, 'נדרשת התחברות למערכת.');
      }

      const idempotencyKey = request.headers.get('Idempotency-Key');
      const { definition } = match;

      if (definition.idempotent === true && (idempotencyKey ?? '') === '') {
        throw new ApiError(API_ERROR_CODES.MISSING_IDEMPOTENCY_KEY, 'חסר מזהה ייחודי לבקשה.', {
          field: 'Idempotency-Key',
        });
      }

      const context = await buildRequestContext(this.options.database, {
        authUserId,
        requestId,
        idempotencyKey: idempotencyKey === '' ? null : idempotencyKey,
        ...(this.options.now ? { now: this.options.now() } : {}),
      });

      const body = parse(definition.bodySchema, request.body, 'body');
      const query = parse(definition.querySchema, queryToObject(request.query), 'query');

      const run = async (): Promise<RouteResponse> =>
        definition.handle({
          context,
          database: this.options.database,
          storage: this.options.storage ?? null,
          body: body as never,
          query: query as never,
          params: match.params,
          meta,
        });

      if (definition.idempotent === true) {
        const result = await withIdempotency(
          this.options.database,
          context,
          { endpoint: `${request.method} ${definition.pattern}`, payload: request.body },
          async () => {
            const response = await run();
            return { status: response.status, body: response.body };
          },
        );
        // A replayed response is reported as replayed. The body is byte for
        // byte what the first call returned, so the flag rides on meta rather
        // than changing what was stored.
        return {
          status: result.status,
          body: result.replayed ? withReplayFlag(result.body) : result.body,
        };
      }

      return await run();
    } catch (thrown) {
      const { body, status, log } = toErrorResponse(thrown, meta);
      this.options.log?.({
        level: status >= 500 ? 'error' : 'warn',
        request_id: log.requestId,
        method: request.method,
        path: request.path,
        code: log.code,
        message: log.message,
        // Redacted: Doc 2 section 19.12 forbids credentials reaching a log,
        // and an error body is exactly where they would otherwise appear.
        cause: redact(serialiseCause(log.cause)),
      });
      return { status, body };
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
