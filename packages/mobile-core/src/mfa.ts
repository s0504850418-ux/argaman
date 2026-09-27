import type { CurrentActor } from '@argaman/api-client';
import type { MfaStep } from '@argaman/shared-types';

/**
 * The second factor on the phone (Doc 2 §19.2).
 *
 * The owner uses the phone as well as the web (DECISIONS.md §18), and the API
 * holds a management session at `aal1` to its factor on every request,
 * whichever shell sent it. So after the password the phone asks for the six
 * digits too — from its own Supabase session, straight to Supabase Auth — and
 * only then opens the staff surface.
 *
 * Enrolment itself stays on the web, on purpose: the authenticator app lives
 * on this same phone, and a QR code shown on the screen of the phone that has
 * to scan it cannot be scanned; and the recovery codes enrolment hands out
 * belong somewhere other than the device whose loss they are for. The phone
 * says where to go instead of offering a half-working flow.
 */

/** What the server said this session must do before anything else. */
export function mfaStepOf(actor: CurrentActor | null): MfaStep {
  return actor?.mfa?.step ?? 'none';
}

interface AuthErrorLike {
  code?: string | undefined;
  status?: number | undefined;
}

/** The slice of supabase-js the challenge needs. The app's client satisfies it. */
export interface PhoneMfaAuth {
  mfa: {
    listFactors: () => Promise<{
      data: { totp: { id: string; status: string }[] } | null;
      error: AuthErrorLike | null;
    }>;
    challengeAndVerify: (params: {
      factorId: string;
      code: string;
    }) => Promise<{ data: unknown; error: AuthErrorLike | null }>;
  };
}

export type PhoneMfaProblem = 'invalid_code' | 'expired' | 'no_factor' | 'offline' | 'unexpected';

export const PHONE_MFA_MESSAGES: Record<PhoneMfaProblem, string> = {
  invalid_code: 'הקוד שגוי. הקלידו את הקוד בן שש הספרות שמופיע עכשיו באפליקציית האימות.',
  expired: 'תוקף הניסיון פג. הקלידו את הקוד שמופיע עכשיו באפליקציה.',
  no_factor: 'לחשבון אין אימות דו-שלבי פעיל.',
  offline: 'אין חיבור לרשת. התחברו לרשת ונסו שוב.',
  unexpected: 'אירעה תקלה. נסו שוב בעוד מספר דקות.',
};

/** Six digits, whatever else was typed around them. */
export function normalizePhoneTotpCode(input: string): string | null {
  const digits = input.replace(/[\s-]/g, '');
  return /^\d{6}$/.test(digits) ? digits : null;
}

function problemFrom(error: AuthErrorLike & { name?: string }): PhoneMfaProblem {
  if (error.code === 'mfa_verification_failed' || error.code === 'invalid_code') {
    return 'invalid_code';
  }
  if (error.code === 'mfa_challenge_expired') return 'expired';
  if (error.name === 'AuthRetryableFetchError') return 'offline';
  return 'unexpected';
}

/**
 * Answers the account's verified TOTP factor. On success supabase-js stores
 * the `aal2` session and announces it (`MFA_CHALLENGE_VERIFIED`), which the
 * session provider adopts like any other new session.
 */
export async function answerPhoneTotp(
  auth: PhoneMfaAuth,
  typed: string,
): Promise<{ ok: true } | { ok: false; problem: PhoneMfaProblem }> {
  const code = normalizePhoneTotpCode(typed);
  if (code === null) return { ok: false, problem: 'invalid_code' };
  try {
    const { data, error } = await auth.mfa.listFactors();
    if (error !== null) return { ok: false, problem: problemFrom(error) };
    const factor = data?.totp.find((candidate) => candidate.status === 'verified');
    if (factor === undefined) return { ok: false, problem: 'no_factor' };
    const verified = await auth.mfa.challengeAndVerify({ factorId: factor.id, code });
    return verified.error === null
      ? { ok: true }
      : { ok: false, problem: problemFrom(verified.error) };
  } catch {
    return { ok: false, problem: 'offline' };
  }
}
