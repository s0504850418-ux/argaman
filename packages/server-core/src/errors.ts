import { API_ERROR_CODES, API_ERROR_HTTP_STATUS } from '@argaman/shared-types';
import type { ApiErrorBody, ApiErrorCode } from '@argaman/shared-types';

/**
 * The only error type handlers throw.
 *
 * Everything a client is allowed to learn about a failure lives here: a stable
 * code, a message safe to display, and optionally the field at fault. The
 * `cause` never reaches the response — API_CONTRACTS.md section 2 forbids
 * stack traces, internal exceptions and secrets in any error body — but it is
 * carried so the server-side log entry, correlated by request id, has the
 * detail an operator needs.
 */
export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;
  readonly field: string | undefined;
  /** Current server state, for a version conflict. See ApiErrorBody.current. */
  readonly current: unknown;
  override readonly cause: unknown;

  constructor(
    code: ApiErrorCode,
    message: string,
    options: { field?: string; cause?: unknown; current?: unknown } = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = API_ERROR_HTTP_STATUS[code];
    this.field = options.field;
    this.current = options.current;
    this.cause = options.cause;
  }

  toBody(): ApiErrorBody {
    return {
      code: this.code,
      message: this.message,
      ...(this.field === undefined ? {} : { field: this.field }),
      ...(this.current === undefined ? {} : { current: this.current }),
    };
  }

  static isApiError(value: unknown): value is ApiError {
    return value instanceof ApiError;
  }
}

export function unauthenticated(message = 'נדרשת התחברות למערכת.'): ApiError {
  return new ApiError(API_ERROR_CODES.UNAUTHENTICATED, message);
}

export function forbidden(message = 'אין לך הרשאה לבצע פעולה זו.'): ApiError {
  return new ApiError(API_ERROR_CODES.FORBIDDEN, message);
}

export function notFound(message = 'הפריט המבוקש לא נמצא.'): ApiError {
  return new ApiError(API_ERROR_CODES.NOT_FOUND, message);
}

/**
 * Cross-tenant refusals deliberately reuse the not-found message rather than
 * confirming that the record exists somewhere else. Telling a caller "this
 * belongs to another customer" is itself a disclosure.
 */
export function crossTenant(): ApiError {
  return new ApiError(API_ERROR_CODES.CROSS_TENANT_ACCESS_DENIED, 'הפריט המבוקש לא נמצא.');
}

export function validationFailed(message: string, field?: string): ApiError {
  return field === undefined
    ? new ApiError(API_ERROR_CODES.VALIDATION_FAILED, message)
    : new ApiError(API_ERROR_CODES.VALIDATION_FAILED, message, { field });
}

export function internalError(cause: unknown): ApiError {
  return new ApiError(API_ERROR_CODES.INTERNAL_ERROR, 'אירעה שגיאה. נסו שוב מאוחר יותר.', {
    cause,
  });
}
