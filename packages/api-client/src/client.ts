import type { ApiErrorCode, ApiResponse, ResponseMeta } from '@argaman/shared-types';

/**
 * The typed client for `/api/v1`.
 *
 * One client for all three apps, so the request shapes, the headers and the
 * error handling are written once rather than three times with three slightly
 * different ideas about what a failure looks like.
 *
 * It speaks the envelope from API_CONTRACTS.md section 2: a failure comes back
 * as a normal HTTP response with `success: false`, and the client turns it into
 * a thrown `ApiClientError` carrying the stable code. Callers branch on the
 * code, never on the message, which is what makes the codes worth freezing.
 */

export class ApiClientError extends Error {
  readonly code: ApiErrorCode | 'NETWORK_ERROR' | 'MALFORMED_RESPONSE';
  readonly status: number;
  readonly field: string | undefined;
  /** Correlates with the server log entry for the same request. */
  readonly requestId: string | undefined;
  /**
   * The entity as the server currently holds it.
   *
   * Present on a version conflict, where OFFLINE_SYNC_SPEC.md section 4 has the
   * current server state travel with the refusal. A device that has been
   * offline needs it to show the technician what their change collided with,
   * and fetching it separately would be a second round trip on the connection
   * that just failed.
   */
  readonly current: unknown;

  constructor(
    code: ApiErrorCode | 'NETWORK_ERROR' | 'MALFORMED_RESPONSE',
    message: string,
    options: { status?: number; field?: string; requestId?: string; current?: unknown } = {},
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.code = code;
    this.status = options.status ?? 0;
    this.field = options.field;
    this.requestId = options.requestId;
    this.current = options.current;
  }
}

/**
 * Whether a parsed body is the envelope API_CONTRACTS.md section 2 defines.
 *
 * Checked rather than cast (QA low finding 2). A proxy's JSON error page, a
 * gateway's `{"message": "..."}`, `null` or an array all parse, and reading
 * `error.code` off one of them threw a raw TypeError where every caller
 * expects an ApiClientError.
 */
function isEnvelope(value: unknown): value is ApiResponse<unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (record['success'] === true) return 'data' in record;
  if (record['success'] !== false) return false;
  const error = record['error'];
  return (
    typeof error === 'object' &&
    error !== null &&
    typeof (error as Record<string, unknown>)['code'] === 'string' &&
    typeof (error as Record<string, unknown>)['message'] === 'string'
  );
}

export interface ApiClientOptions {
  /** Base URL of the API, including the /api/v1 path if the deployment uses one. */
  baseUrl: string;
  /**
   * Supplies the current access token. A function rather than a value, because
   * the token is refreshed underneath the client and a captured one goes stale.
   */
  getAccessToken: () => Promise<string | null> | string | null;
  fetch?: typeof globalThis.fetch;
  /** Generates idempotency keys. Overridable so tests can make them stable. */
  newIdempotencyKey?: () => string;
}

export interface RequestOptions {
  query?: Record<string, string | number | boolean | null | undefined>;
  /**
   * Reuse a key to make a retry idempotent. Left unset, one is generated per
   * call, which protects against a double submit but not against a retry the
   * caller drives itself.
   */
  idempotencyKey?: string;
  signal?: AbortSignal;
}

export class ApiClient {
  private readonly options: ApiClientOptions;

  constructor(options: ApiClientOptions) {
    this.options = options;
  }

  async get<T>(
    path: string,
    options: RequestOptions = {},
  ): Promise<{ data: T; meta: ResponseMeta }> {
    return this.request<T>('GET', path, undefined, options);
  }

  async post<T>(
    path: string,
    body: unknown,
    options: RequestOptions = {},
  ): Promise<{ data: T; meta: ResponseMeta }> {
    return this.request<T>('POST', path, body, options);
  }

  async patch<T>(
    path: string,
    body: unknown,
    options: RequestOptions = {},
  ): Promise<{ data: T; meta: ResponseMeta }> {
    return this.request<T>('PATCH', path, body, options);
  }

  /**
   * A soft-delete, which is the only kind this API performs.
   *
   * No body: the resource being removed is named by the path, and a delete
   * that took one would invite somebody to pass an option that changes what
   * "delete" means.
   */
  async delete<T>(
    path: string,
    options: RequestOptions = {},
  ): Promise<{ data: T; meta: ResponseMeta }> {
    return this.request<T>('DELETE', path, undefined, options);
  }

  private async request<T>(
    method: string,
    path: string,
    body: unknown,
    options: RequestOptions,
  ): Promise<{ data: T; meta: ResponseMeta }> {
    const doFetch = this.options.fetch ?? globalThis.fetch;
    const token = await this.options.getAccessToken();

    const headers: Record<string, string> = { Accept: 'application/json' };
    if (token !== null && token !== '') headers['Authorization'] = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    if (method !== 'GET') {
      // Every state-changing endpoint requires the header, so the client always
      // sends one rather than leaving each caller to remember.
      headers['Idempotency-Key'] = options.idempotencyKey ?? this.newKey();
    }

    const init: RequestInit = { method, headers };
    if (body !== undefined) init.body = JSON.stringify(body);
    if (options.signal !== undefined) init.signal = options.signal;

    let response: Response;
    try {
      response = await doFetch(this.buildUrl(path, options.query), init);
    } catch {
      // A transport failure is not an API error and has no code of its own, so
      // it gets one here rather than surfacing as an unhandled exception.
      throw new ApiClientError('NETWORK_ERROR', 'לא ניתן להתחבר לשרת. בדקו את החיבור לרשת.');
    }

    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      throw new ApiClientError('MALFORMED_RESPONSE', 'תשובת השרת אינה תקינה.', {
        status: response.status,
      });
    }

    if (!isEnvelope(parsed)) {
      throw new ApiClientError('MALFORMED_RESPONSE', 'תשובת השרת אינה תקינה.', {
        status: response.status,
      });
    }
    const payload = parsed as ApiResponse<T>;

    if (!payload.success) {
      throw new ApiClientError(payload.error.code, payload.error.message, {
        status: response.status,
        ...(payload.error.field ? { field: payload.error.field } : {}),
        ...(typeof payload.meta?.request_id === 'string'
          ? { requestId: payload.meta.request_id }
          : {}),
        ...(payload.error.current === undefined ? {} : { current: payload.error.current }),
      });
    }

    return { data: payload.data, meta: payload.meta };
  }

  private buildUrl(path: string, query: RequestOptions['query']): string {
    const base = this.options.baseUrl.replace(/\/$/, '');
    const url = new URL(`${base}${path.startsWith('/') ? path : `/${path}`}`);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value === null || value === undefined || value === '') continue;
      url.searchParams.set(key, String(value));
    }
    return url.toString();
  }

  private newKey(): string {
    return this.options.newIdempotencyKey?.() ?? crypto.randomUUID();
  }
}
