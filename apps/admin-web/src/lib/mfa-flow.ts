/**
 * The second factor on the web (Doc 2 §19.2): answering it after the
 * password, enrolling one, and the recovery codes shown once.
 *
 * Everything runs on the server, like the rest of this application (no
 * `use client`; the session is an httpOnly cookie and the token never reaches
 * the browser). The TOTP calls go from the server's Supabase client — the
 * person's own session — straight to Supabase Auth; the API is asked only for
 * what it adds: the status, the recovery codes, and removing a factor.
 *
 * Free of Next and of `@/` imports, so the pages and the tests run the same
 * code (tests/unit/admin-mfa-flow.test.ts drives it with the real supabase-js
 * against the suite's model of Supabase Auth).
 */

import type { MfaStep } from '@argaman/shared-types';

// ---------------------------------------------------------------------------
// Where a person goes
// ---------------------------------------------------------------------------

export const MFA_CHALLENGE_PATH = '/auth/mfa';
export const MFA_RECOVERY_PATH = '/auth/mfa/recovery';
export const MFA_SETUP_PATH = '/auth/mfa/setup';
export const MFA_CODES_PATH = '/auth/mfa/codes';
export const SECURITY_SETTINGS_PATH = '/settings/security';

/** Where the staff shell sends somebody the API is holding at the second factor. */
export function mfaDetourFor(step: MfaStep | undefined): string | null {
  if (step === 'challenge') return MFA_CHALLENGE_PATH;
  if (step === 'enrol') return MFA_SETUP_PATH;
  return null;
}

interface AssuranceLevels {
  currentLevel: string | null;
  nextLevel: string | null;
}

/**
 * After the password: the code screen when the account has a factor this
 * session has not answered, otherwise the root, which routes by actor.
 */
export function destinationAfterPassword(levels: AssuranceLevels | null): string {
  if (levels === null) return '/';
  return levels.nextLevel === 'aal2' && levels.currentLevel !== 'aal2' ? MFA_CHALLENGE_PATH : '/';
}

// ---------------------------------------------------------------------------
// The slice of supabase-js this needs. The real client satisfies it.
// ---------------------------------------------------------------------------

interface AuthErrorLike {
  code?: string | undefined;
  status?: number | undefined;
  name?: string | undefined;
}

interface FactorLike {
  id: string;
  factor_type: string;
  status: string;
}

export interface MfaAuth {
  mfa: {
    listFactors: () => Promise<{
      data: { all: FactorLike[]; totp: FactorLike[] } | null;
      error: AuthErrorLike | null;
    }>;
    getAuthenticatorAssuranceLevel: () => Promise<{
      data: AssuranceLevels | null;
      error: AuthErrorLike | null;
    }>;
    challengeAndVerify: (params: {
      factorId: string;
      code: string;
    }) => Promise<{ data: unknown; error: AuthErrorLike | null }>;
    enroll: (params: {
      factorType: 'totp';
      friendlyName?: string;
      issuer?: string;
    }) => Promise<{ data: unknown; error: AuthErrorLike | null }>;
    unenroll: (params: {
      factorId: string;
    }) => Promise<{ data: unknown; error: AuthErrorLike | null }>;
  };
}

// ---------------------------------------------------------------------------
// Answering the factor
// ---------------------------------------------------------------------------

export type MfaProblem =
  | 'invalid_code'
  | 'expired'
  | 'no_factor'
  | 'recovery_refused'
  | 'rate_limited'
  | 'not_configured'
  | 'unexpected';

export const MFA_PROBLEMS: readonly MfaProblem[] = [
  'invalid_code',
  'expired',
  'no_factor',
  'recovery_refused',
  'rate_limited',
  'not_configured',
  'unexpected',
];

export function parseMfaProblem(value: string | null | undefined): MfaProblem | null {
  return (MFA_PROBLEMS as readonly string[]).includes(value ?? '') ? (value as MfaProblem) : null;
}

/** Six digits, whatever else was typed around them (spaces, a dash from a copy). */
export function normalizeTotpCode(input: string): string | null {
  const digits = input.replace(/[\s-]/g, '');
  return /^\d{6}$/.test(digits) ? digits : null;
}

function problemFrom(error: AuthErrorLike): MfaProblem {
  if (error.code === 'mfa_verification_failed' || error.code === 'invalid_code') {
    return 'invalid_code';
  }
  if (error.code === 'mfa_challenge_expired') return 'expired';
  if (error.code === 'over_request_rate_limit' || error.status === 429) return 'rate_limited';
  return 'unexpected';
}

export type MfaOutcome = { ok: true } | { ok: false; problem: MfaProblem };

/**
 * Answers the account's verified TOTP factor with a code. On success Supabase
 * raises the session to `aal2` and the client stores it (the cookie, on the
 * web).
 */
export async function answerTotp(auth: MfaAuth, typed: string): Promise<MfaOutcome> {
  const code = normalizeTotpCode(typed);
  if (code === null) return { ok: false, problem: 'invalid_code' };
  try {
    const { data, error } = await auth.mfa.listFactors();
    if (error !== null) return { ok: false, problem: problemFrom(error) };
    const factor = data?.totp.find((candidate) => candidate.status === 'verified');
    if (factor === undefined) return { ok: false, problem: 'no_factor' };

    const verified = await auth.mfa.challengeAndVerify({ factorId: factor.id, code });
    if (verified.error !== null) return { ok: false, problem: problemFrom(verified.error) };
    return { ok: true };
  } catch {
    return { ok: false, problem: 'unexpected' };
  }
}

// ---------------------------------------------------------------------------
// Enrolling
// ---------------------------------------------------------------------------

export const MFA_ISSUER = 'ארגמן';
export const MFA_FRIENDLY_NAME = 'אפליקציית אימות';

export interface PendingEnrolment {
  factorId: string;
  /** An `data:image/svg+xml` URL, as supabase-js returns it. */
  qrCode: string;
  /** Base-32, for typing into the app by hand. */
  secret: string;
  /** `otpauth://…` — on a phone, a link that opens the authenticator app. */
  uri: string;
}

/**
 * Starts a TOTP enrolment for the signed-in account.
 *
 * Any unverified factor left from an earlier attempt is removed first: it can
 * never be answered (its secret was shown once and is gone), and Supabase
 * refuses a second factor with the same name.
 */
export async function startEnrolment(auth: MfaAuth): Promise<PendingEnrolment | null> {
  try {
    const listed = await auth.mfa.listFactors();
    for (const factor of listed.data?.all ?? []) {
      if (factor.factor_type === 'totp' && factor.status !== 'verified') {
        await auth.mfa.unenroll({ factorId: factor.id });
      }
    }

    const { data, error } = await auth.mfa.enroll({
      factorType: 'totp',
      friendlyName: MFA_FRIENDLY_NAME,
      issuer: MFA_ISSUER,
    });
    if (error !== null || data === null || typeof data !== 'object') return null;
    const enrolled = data as {
      id?: unknown;
      totp?: { qr_code?: unknown; secret?: unknown; uri?: unknown };
    };
    if (
      typeof enrolled.id !== 'string' ||
      typeof enrolled.totp?.qr_code !== 'string' ||
      typeof enrolled.totp.secret !== 'string' ||
      typeof enrolled.totp.uri !== 'string'
    ) {
      return null;
    }
    return {
      factorId: enrolled.id,
      qrCode: enrolled.totp.qr_code,
      secret: enrolled.totp.secret,
      uri: enrolled.totp.uri,
    };
  } catch {
    return null;
  }
}

/** Confirms a new factor with the first code the app shows. The session becomes `aal2`. */
export async function confirmEnrolment(
  auth: MfaAuth,
  factorId: string,
  typed: string,
): Promise<MfaOutcome> {
  const code = normalizeTotpCode(typed);
  if (code === null) return { ok: false, problem: 'invalid_code' };
  try {
    const { error } = await auth.mfa.challengeAndVerify({ factorId, code });
    return error === null ? { ok: true } : { ok: false, problem: problemFrom(error) };
  } catch {
    return { ok: false, problem: 'unexpected' };
  }
}

/** The base-32 secret in groups of four, for typing. */
export function groupSecret(secret: string): string {
  return secret.match(/.{1,4}/g)?.join(' ') ?? secret;
}

// ---------------------------------------------------------------------------
// The recovery codes, shown once
// ---------------------------------------------------------------------------

/**
 * The codes travel from the action that received them to the one page that
 * shows them in a cookie: httpOnly, `SameSite=Strict`, scoped to that page's
 * path and gone in five minutes or when the person says they have saved them.
 * Nothing else ever holds them in plain text — the API stores only hashes.
 */
export const RECOVERY_CODES_COOKIE = 'argaman_mfa_codes';
export const RECOVERY_CODES_COOKIE_SECONDS = 300;

const CODE_SHAPE = /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;

export function serializeRecoveryCodes(codes: readonly string[]): string {
  return codes.filter((code) => CODE_SHAPE.test(code)).join('.');
}

/** The codes a cookie holds, or none if it holds anything else. */
export function parseRecoveryCodes(value: string | undefined): string[] {
  if (value === undefined || value === '') return [];
  const codes = value.split('.');
  return codes.every((code) => CODE_SHAPE.test(code)) ? codes : [];
}

export function recoveryCodesCookieOptions(secure: boolean) {
  return {
    httpOnly: true,
    secure,
    sameSite: 'strict' as const,
    path: MFA_CODES_PATH,
    maxAge: RECOVERY_CODES_COOKIE_SECONDS,
  };
}

// ---------------------------------------------------------------------------
// What a person reads
// ---------------------------------------------------------------------------

export const MFA_PROBLEM_MESSAGES: Record<MfaProblem, string> = {
  invalid_code: 'הקוד שגוי. הקלידו את הקוד בן שש הספרות שמופיע עכשיו באפליקציית האימות.',
  expired: 'תוקף הניסיון פג. הקלידו את הקוד שמופיע עכשיו באפליקציה.',
  no_factor: 'לחשבון אין אימות דו-שלבי פעיל.',
  recovery_refused: 'קוד השחזור שגוי או שכבר נעשה בו שימוש.',
  rate_limited: 'בוצעו יותר מדי ניסיונות. המתינו מספר דקות ונסו שוב.',
  not_configured: 'השירות אינו זמין בסביבה זו. פנו למנהל המערכת.',
  unexpected: 'אירעה תקלה. נסו שוב בעוד מספר דקות.',
};
