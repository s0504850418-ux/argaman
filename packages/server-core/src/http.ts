import { API_ERROR_CODES } from '@argaman/shared-types';
import type { ApiFailure, ApiSuccess, ResponseMeta } from '@argaman/shared-types';

import { ApiError } from './errors.ts';

/**
 * The single response envelope from API_CONTRACTS.md section 2.
 *
 * Every handler returns through here, so no endpoint can invent its own shape
 * and no failure can escape carrying internal detail: an unrecognised error
 * becomes INTERNAL_ERROR with a generic message, and the real cause goes to
 * the log under the same request id.
 */

export function success<TData>(data: TData, meta: ResponseMeta): ApiSuccess<TData> {
  return { success: true, data, meta };
}

export function paginated<TItem>(
  items: TItem[],
  meta: ResponseMeta & { next_cursor: string | null },
): ApiSuccess<{ items: TItem[] }> {
  return { success: true, data: { items }, meta };
}

export function failure(error: ApiError, meta: ResponseMeta): ApiFailure {
  return { success: false, error: error.toBody(), meta };
}

export interface ErrorLogEntry {
  requestId: string;
  code: string;
  message: string;
  cause: unknown;
}

/**
 * Turns anything thrown into a response body plus a log entry.
 *
 * Returning both, rather than logging as a side effect, keeps this pure and
 * therefore testable: a test can assert that an unexpected error produces a
 * generic body AND that the real cause was preserved for the log.
 */
export function toErrorResponse(
  thrown: unknown,
  meta: ResponseMeta,
): { body: ApiFailure; status: number; log: ErrorLogEntry } {
  const error = ApiError.isApiError(thrown)
    ? thrown
    : new ApiError(API_ERROR_CODES.INTERNAL_ERROR, 'אירעה שגיאה. נסו שוב מאוחר יותר.', {
        cause: thrown,
      });

  return {
    body: failure(error, meta),
    status: error.status,
    log: {
      requestId: meta.request_id,
      code: error.code,
      message: error.message,
      cause: error.cause ?? thrown,
    },
  };
}

/** Keys whose values must never reach a log or an error report (Doc 2 section 19.12). */
const REDACTED_KEYS = new Set([
  'authorization',
  'apikey',
  'api_key',
  'password',
  'new_password',
  'current_password',
  'initial_password',
  'token',
  'access_token',
  'refresh_token',
  'service_role_key',
  'anon_key',
  'encrypted_password',
  'secret',
  'cookie',
  'set-cookie',
]);

/**
 * Strips credentials before anything is logged or sent to Sentry.
 *
 * Doc 2 section 19.12 makes logging a password or token an absolute
 * prohibition rather than a preference, so the redaction is applied centrally
 * instead of relying on each call site to remember.
 */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[truncated]';
  if (value === null || typeof value !== 'object') return value;

  if (Array.isArray(value)) {
    return value.map((entry) => redact(entry, depth + 1));
  }

  const output: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    output[key] = REDACTED_KEYS.has(key.toLowerCase()) ? '[redacted]' : redact(entry, depth + 1);
  }
  return output;
}
