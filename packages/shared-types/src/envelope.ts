import type { ApiErrorCode } from './errors.ts';

/**
 * The one response shape used by every endpoint, success or failure
 * (API_CONTRACTS.md §2). Clients never have to guess at a per-endpoint shape.
 */

export interface ResponseMeta {
  /** Correlation id tying the response to a server log entry (Doc 2 §19.12). */
  request_id: string;
  /** Present on list endpoints only; cursor-based, never offset (§6). */
  next_cursor?: string | null;
  /**
   * True when this response was replayed from a stored idempotency record
   * rather than produced by running the operation again.
   *
   * OFFLINE_SYNC_SPEC.md §4 distinguishes `applied` from `already_applied`.
   * Both mean the change is on the server and the queue entry can be retired,
   * but a sync engine that cannot tell them apart cannot report honestly on
   * what it actually did.
   */
  replayed?: boolean;
}

export interface ApiSuccess<TData> {
  success: true;
  data: TData;
  meta: ResponseMeta;
}

export interface ApiErrorBody {
  code: ApiErrorCode;
  /** Human-readable and safe to show to an end user. Never a stack trace. */
  message: string;
  /** Set for validation errors so a form can highlight the offending input. */
  field?: string;
  /**
   * The entity as the server currently holds it.
   *
   * Set only on a version conflict, where OFFLINE_SYNC_SPEC.md §4 requires the
   * current server state to travel with the refusal: a device that has been
   * offline needs to know what it lost to, and asking it to make a second
   * request to find out is a round trip on the connection that just failed.
   *
   * Never an internal detail — it is the same projection the caller could read
   * from the entity's own endpoint, and they have just been authorized for it.
   */
  current?: unknown;
}

export interface ApiFailure {
  success: false;
  error: ApiErrorBody;
  meta: ResponseMeta;
}

export type ApiResponse<TData> = ApiSuccess<TData> | ApiFailure;

export interface Paginated<TItem> {
  items: TItem[];
}

export function isApiSuccess<TData>(response: ApiResponse<TData>): response is ApiSuccess<TData> {
  return response.success;
}
