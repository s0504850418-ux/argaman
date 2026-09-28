/**
 * Stable machine-readable error codes (API_CONTRACTS.md §2).
 *
 * Once shipped, a code's meaning never changes — clients branch on these. New
 * codes may be added; existing ones may not be repurposed or removed inside
 * `v1`.
 */
export const API_ERROR_CODES = {
  // --- authentication / session -------------------------------------------
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  SESSION_EXPIRED: 'SESSION_EXPIRED',
  ACCOUNT_DISABLED: 'ACCOUNT_DISABLED',

  // --- second factor (Doc 2 §19.2) -----------------------------------------
  /**
   * The session is at the first assurance level and the account has a second
   * factor whose code has not been answered yet.
   */
  MFA_REQUIRED: 'MFA_REQUIRED',
  /** The role must enrol a second factor before it may do anything else. */
  MFA_ENROLLMENT_REQUIRED: 'MFA_ENROLLMENT_REQUIRED',

  // --- authorization -------------------------------------------------------
  FORBIDDEN: 'FORBIDDEN',
  CROSS_TENANT_ACCESS_DENIED: 'CROSS_TENANT_ACCESS_DENIED',
  ROLE_NOT_PERMITTED: 'ROLE_NOT_PERMITTED',

  // --- validation ----------------------------------------------------------
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  MISSING_IDEMPOTENCY_KEY: 'MISSING_IDEMPOTENCY_KEY',
  IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD: 'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD',
  UNSUPPORTED_FILE_TYPE: 'UNSUPPORTED_FILE_TYPE',
  FILE_TOO_LARGE: 'FILE_TOO_LARGE',

  // --- resource ------------------------------------------------------------
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  VERSION_CONFLICT: 'VERSION_CONFLICT',

  // --- state machines ------------------------------------------------------
  INVALID_STATUS_TRANSITION: 'INVALID_STATUS_TRANSITION',
  TICKET_PHOTO_REQUIRED: 'TICKET_PHOTO_REQUIRED',
  INCOMPLETE_REASON_REQUIRED: 'INCOMPLETE_REASON_REQUIRED',
  CANCELLATION_WINDOW_CLOSED: 'CANCELLATION_WINDOW_CLOSED',
  TICKET_REQUIRES_VISIT: 'TICKET_REQUIRES_VISIT',
  /**
   * A customer asked to move a visit less than seven days before it (round
   * 2a, 2026-09-29): the customer's visit window of STATE_MACHINES.md
   * section 2 has closed, and the office decides by telephone.
   */
  VISIT_CHANGE_WINDOW_CLOSED: 'VISIT_CHANGE_WINDOW_CLOSED',

  // --- plans ---------------------------------------------------------------
  PLAN_DOWNGRADE_NOT_PERMITTED: 'PLAN_DOWNGRADE_NOT_PERMITTED',
  PLAN_NOTICE_PERIOD_NOT_MET: 'PLAN_NOTICE_PERIOD_NOT_MET',
  PLAN_VERSION_OVERLAP: 'PLAN_VERSION_OVERLAP',
  NO_ACTIVE_PLAN: 'NO_ACTIVE_PLAN',

  // --- overages ------------------------------------------------------------
  OVERAGE_APPROVAL_TIMEOUT: 'OVERAGE_APPROVAL_TIMEOUT',
  OVERAGE_WITHIN_TOLERANCE: 'OVERAGE_WITHIN_TOLERANCE',
  OVERAGE_MANAGEMENT_REVIEW_REQUIRED: 'OVERAGE_MANAGEMENT_REVIEW_REQUIRED',
  MANUAL_APPROVAL_REQUIRES_OFFICE_STAFF: 'MANUAL_APPROVAL_REQUIRES_OFFICE_STAFF',

  // --- SOS -----------------------------------------------------------------
  SOS_ESCALATION_REQUIRES_CLAIM: 'SOS_ESCALATION_REQUIRES_CLAIM',
  SOS_ESCALATION_TECHNICIAN_ONLY: 'SOS_ESCALATION_TECHNICIAN_ONLY',
  SOS_ALREADY_CLAIMED: 'SOS_ALREADY_CLAIMED',

  // --- quotes --------------------------------------------------------------
  QUOTE_REQUIRES_MANAGEMENT_APPROVAL: 'QUOTE_REQUIRES_MANAGEMENT_APPROVAL',

  // --- finance -------------------------------------------------------------
  PARTIAL_PAYMENT_NOT_SUPPORTED: 'PARTIAL_PAYMENT_NOT_SUPPORTED',
  CHARGE_ALREADY_PAID: 'CHARGE_ALREADY_PAID',
  PAYMENT_RECORDING_OWNER_ADMIN_ONLY: 'PAYMENT_RECORDING_OWNER_ADMIN_ONLY',
  CHARGE_SOURCE_UNRESOLVED: 'CHARGE_SOURCE_UNRESOLVED',
  /** A credit larger than what is left of the charge it corrects (DECISIONS.md §31). */
  CREDIT_EXCEEDS_CHARGE: 'CREDIT_EXCEEDS_CHARGE',
  /** A credit larger than the customer's open balance (DECISIONS.md §31, amended). */
  CREDIT_EXCEEDS_BALANCE: 'CREDIT_EXCEEDS_BALANCE',
  /**
   * A payment larger than the customer's open balance. Conservative default,
   * night round 2026-09-28: DECISIONS.md §31 means Argaman never owes a
   * customer money, so a payment that would push a customer's balance below
   * zero — a full-settlement payment on a charge already reduced by a credit
   * — is refused rather than recorded. Existing payments and credits are
   * append-only and are never rewritten by this rule.
   */
  PAYMENT_EXCEEDS_BALANCE: 'PAYMENT_EXCEEDS_BALANCE',
  IMPORT_VALIDATION_FAILED: 'IMPORT_VALIDATION_FAILED',
  IMPORT_BATCH_NOT_CONFIRMABLE: 'IMPORT_BATCH_NOT_CONFIRMABLE',
  /** The file matches an earlier import; continuing needs an explicit confirmation (DECISIONS.md §40). */
  IMPORT_DUPLICATE_UNCONFIRMED: 'IMPORT_DUPLICATE_UNCONFIRMED',
  /** The work does not fit the quota left and has no approved overage yet (DECISIONS.md §40). */
  QUOTA_APPROVAL_REQUIRED: 'QUOTA_APPROVAL_REQUIRED',

  // --- offline sync --------------------------------------------------------
  SYNC_REJECTED_ILLEGAL_TRANSITION: 'SYNC_REJECTED_ILLEGAL_TRANSITION',
  SYNC_OFFLINE_NOT_PERMITTED_FOR_RESOURCE: 'SYNC_OFFLINE_NOT_PERMITTED_FOR_RESOURCE',

  // --- infrastructure ------------------------------------------------------
  RATE_LIMITED: 'RATE_LIMITED',
  UPSTREAM_PROVIDER_UNAVAILABLE: 'UPSTREAM_PROVIDER_UNAVAILABLE',
  NOT_CONFIGURED: 'NOT_CONFIGURED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[keyof typeof API_ERROR_CODES];

/** HTTP status paired with each code, so handlers never invent their own. */
export const API_ERROR_HTTP_STATUS: Readonly<Record<ApiErrorCode, number>> = {
  UNAUTHENTICATED: 401,
  INVALID_CREDENTIALS: 401,
  SESSION_EXPIRED: 401,
  ACCOUNT_DISABLED: 403,

  MFA_REQUIRED: 403,
  MFA_ENROLLMENT_REQUIRED: 403,

  FORBIDDEN: 403,
  CROSS_TENANT_ACCESS_DENIED: 403,
  ROLE_NOT_PERMITTED: 403,

  VALIDATION_FAILED: 422,
  MISSING_IDEMPOTENCY_KEY: 400,
  IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD: 409,
  UNSUPPORTED_FILE_TYPE: 415,
  FILE_TOO_LARGE: 413,

  NOT_FOUND: 404,
  CONFLICT: 409,
  VERSION_CONFLICT: 409,

  INVALID_STATUS_TRANSITION: 409,
  TICKET_PHOTO_REQUIRED: 422,
  INCOMPLETE_REASON_REQUIRED: 422,
  CANCELLATION_WINDOW_CLOSED: 409,
  TICKET_REQUIRES_VISIT: 422,
  VISIT_CHANGE_WINDOW_CLOSED: 409,

  PLAN_DOWNGRADE_NOT_PERMITTED: 409,
  PLAN_NOTICE_PERIOD_NOT_MET: 409,
  PLAN_VERSION_OVERLAP: 409,
  NO_ACTIVE_PLAN: 409,

  OVERAGE_APPROVAL_TIMEOUT: 409,
  OVERAGE_WITHIN_TOLERANCE: 422,
  OVERAGE_MANAGEMENT_REVIEW_REQUIRED: 409,
  MANUAL_APPROVAL_REQUIRES_OFFICE_STAFF: 403,

  SOS_ESCALATION_REQUIRES_CLAIM: 409,
  SOS_ESCALATION_TECHNICIAN_ONLY: 403,
  SOS_ALREADY_CLAIMED: 409,

  QUOTE_REQUIRES_MANAGEMENT_APPROVAL: 409,

  PARTIAL_PAYMENT_NOT_SUPPORTED: 422,
  CHARGE_ALREADY_PAID: 409,
  PAYMENT_RECORDING_OWNER_ADMIN_ONLY: 403,
  CHARGE_SOURCE_UNRESOLVED: 409,
  CREDIT_EXCEEDS_CHARGE: 422,
  CREDIT_EXCEEDS_BALANCE: 422,
  PAYMENT_EXCEEDS_BALANCE: 422,
  IMPORT_VALIDATION_FAILED: 422,
  IMPORT_BATCH_NOT_CONFIRMABLE: 409,
  IMPORT_DUPLICATE_UNCONFIRMED: 409,
  QUOTA_APPROVAL_REQUIRED: 409,

  SYNC_REJECTED_ILLEGAL_TRANSITION: 409,
  SYNC_OFFLINE_NOT_PERMITTED_FOR_RESOURCE: 422,

  RATE_LIMITED: 429,
  UPSTREAM_PROVIDER_UNAVAILABLE: 502,
  NOT_CONFIGURED: 503,
  INTERNAL_ERROR: 500,
};
