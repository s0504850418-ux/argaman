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
  /**
   * How long one request may take, from sending it to reading the whole
   * answer, before it is abandoned as a network failure (`NETWORK_ERROR`).
   * Unset: no deadline of the client's own, which is how every client was
   * built before this option and how the web app still is.
   *
   * Set through `withTimeout` for the offline sync engine. A technician with
   * one bar of signal is often not offline but half-online: the request
   * leaves and nothing comes back, and React Native's Android networking sets
   * no timeout of its own. Without a deadline that request is awaited for as
   * long as the app stays open, and every later sync waits behind it.
   * Abandoning it is safe for exactly the requests the engine sends: each
   * carries its `client_change_id` as the idempotency key, so if the server
   * did commit, the retry is answered from the stored response instead of
   * running twice.
   */
  timeoutMs?: number;
  /**
   * Headers added to every request - display mode's X-Display-As (finding
   * 20) rides here. A function, read per request, so entering and leaving
   * the mode needs no new client.
   */
  extraHeaders?: () => Record<string, string> | Promise<Record<string, string>>;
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

  /**
   * The same client — same base URL, same token source, same transport — with
   * a deadline on every request. A new client rather than a mutation, so the
   * screens sharing the original keep theirs as it was.
   */
  withTimeout(timeoutMs: number): ApiClient {
    return new ApiClient({ ...this.options, timeoutMs });
  }

  /**
   * The same client, sending the token only while `accepts` says it is still
   * the right one — otherwise the request goes without it and the server
   * answers UNAUTHENTICATED.
   *
   * For work that belongs to one person rather than to whoever is signed in
   * now. The offline sync engine drains one person's queue; the token source
   * follows the phone's session. A sign-out and a second person's sign-in
   * while a drain was still running sent the rest of the first person's
   * queue under the second person's name. Bound to the queue's owner, the
   * drain stops at the change of hands with the rest sealed (DECISIONS.md
   * §23), exactly as it does for a revoked session.
   */
  withTokenGuard(accepts: (token: string) => boolean): ApiClient {
    const source = this.options.getAccessToken;
    return new ApiClient({
      ...this.options,
      getAccessToken: async () => {
        const token = await source();
        return token !== null && token !== '' && accepts(token) ? token : null;
      },
    });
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
    for (const [name, value] of Object.entries((await this.options.extraHeaders?.()) ?? {})) {
      headers[name] = value;
    }
    if (token !== null && token !== '') headers['Authorization'] = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    if (method !== 'GET') {
      // Every state-changing endpoint requires the header, so the client always
      // sends one rather than leaving each caller to remember.
      headers['Idempotency-Key'] = options.idempotencyKey ?? this.newKey();
    }

    const init: RequestInit = { method, headers };
    if (body !== undefined) init.body = JSON.stringify(body);

    // The deadline, when there is one, covers the whole exchange: a body that
    // stalls after the headers arrived is as dead as a request that never left.
    const deadline = startDeadline(this.options.timeoutMs, options.signal);
    if (deadline.signal !== undefined) init.signal = deadline.signal;

    try {
      return await this.exchange<T>(doFetch, this.buildUrl(path, options.query), init, deadline);
    } finally {
      deadline.clear();
    }
  }

  private async exchange<T>(
    doFetch: typeof globalThis.fetch,
    url: string,
    init: RequestInit,
    deadline: Deadline,
  ): Promise<{ data: T; meta: ResponseMeta }> {
    let response: Response;
    try {
      response = await doFetch(url, init);
    } catch {
      // A transport failure is not an API error and has no code of its own, so
      // it gets one here rather than surfacing as an unhandled exception.
      throw networkError(deadline);
    }

    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      // Cut off mid-body by the deadline or by the caller: the network failed,
      // the server did not answer with nonsense.
      if (deadline.signal?.aborted === true) throw networkError(deadline);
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

/** One request's deadline: the signal the transport is given, and how it ended. */
interface Deadline {
  /** What the transport is handed; the caller's own signal when there is no deadline. */
  signal: AbortSignal | undefined;
  /** True once the deadline, not the caller, ended the request. */
  expired: () => boolean;
  /** Stops the timer and lets go of the caller's signal. Always called. */
  clear: () => void;
}

function startDeadline(
  timeoutMs: number | undefined,
  callerSignal: AbortSignal | undefined,
): Deadline {
  if (timeoutMs === undefined || !(timeoutMs > 0)) {
    return { signal: callerSignal, expired: () => false, clear: () => undefined };
  }

  const controller = new AbortController();
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    controller.abort();
  }, timeoutMs);
  // A caller that aborts first still ends the request at once.
  const forward = () => {
    controller.abort();
  };
  if (callerSignal?.aborted === true) controller.abort();
  else callerSignal?.addEventListener('abort', forward, { once: true });

  return {
    signal: controller.signal,
    expired: () => expired,
    clear: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', forward);
    },
  };
}

function networkError(deadline: Deadline): ApiClientError {
  return new ApiClientError(
    'NETWORK_ERROR',
    deadline.expired()
      ? 'השרת לא ענה בזמן. בדקו את החיבור לרשת.'
      : 'לא ניתן להתחבר לשרת. בדקו את החיבור לרשת.',
  );
}

/**
 * The auth user a Supabase access token was issued to — its `sub` claim — or
 * null for anything that is not a readable JWT.
 *
 * Read, not verified: the signature is the server's to check, and is checked
 * on every request. This answers only "whose token is this?" on the device,
 * for `withTokenGuard`, where a wrong answer can only withhold a token.
 */
export function accessTokenSubject(token: string): string | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1]!.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    // Parsed as the decoded bytes, one character each, without TextDecoder
    // (not every React Native engine has one). Non-ASCII claims — a Hebrew
    // name in the metadata — come out garbled but still valid JSON, because no
    // UTF-8 byte is a JSON control character; `sub` is an ASCII uuid.
    const payload: unknown = JSON.parse(atob(padded));
    if (typeof payload !== 'object' || payload === null) return null;
    const subject = (payload as { sub?: unknown }).sub;
    return typeof subject === 'string' && subject !== '' ? subject : null;
  } catch {
    return null;
  }
}
