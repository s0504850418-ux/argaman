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
