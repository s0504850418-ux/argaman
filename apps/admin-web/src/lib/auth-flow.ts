/**
 * The way into an account that has no password yet, and back into one whose
 * password is lost.
 *
 * QA finding B2: an invited person followed the e-mailed link and was sent to
 * /login, with no password to type and no way to choose one. The proxy
 * redirected every request without a session to /login — including the link
 * itself — and nothing in the web application could turn an invitation or a
 * recovery link into a session.
 *
 * How it works now, all of it on the server (this application has no
 * `use client`, and a server never sees a URL's `#hash`):
 *
 *   1. Supabase's Invite and Reset Password e-mails link to
 *      `<site>/auth/confirm?token_hash=…&type=invite|recovery`. The templates
 *      live in `supabase/templates/` and are configured for the local stack in
 *      `supabase/config.toml`; the hosted project needs the same templates set
 *      once in its dashboard (STAGING_RUNBOOK.md). A link that still arrives
 *      the old way — tokens in the `#hash` — carries nothing the server can
 *      read, and is answered with a clear message, never with /login.
 *   2. `/auth/confirm` verifies the token hash (or exchanges a PKCE `code`,
 *      for a reset the person requested from this browser), which sets the
 *      session cookies, and redirects — with no token in the URL — to
 *      `/auth/set-password` for an invitation or a recovery.
 *   3. `/auth/set-password` requires that session, validates the new password
 *      and saves it. The root then routes by actor: the portal for a customer,
 *      the staff screens for an employee.
 *   4. `/auth/forgot-password` asks for a reset link and says the same thing
 *      whether or not the address exists.
 *
 * The mobile app takes no part: an invited technician opens the link in the
 * phone's browser, chooses a password on the web, and signs in to the app with
 * it. The app handles no auth links at all, so none can arrive broken there.
 *
 * Everything below is free of Next and of `@/` imports, so the route handler,
 * the pages and the tests run the same code.
 */

// ---------------------------------------------------------------------------
// Which paths are open without a session
// ---------------------------------------------------------------------------

/** Exactly the pages a person without a session must be able to reach. */
export const PUBLIC_AUTH_PATHS = [
  '/login',
  '/auth/confirm',
  '/auth/set-password',
  '/auth/forgot-password',
  '/auth/error',
] as const;

export function isPublicPath(pathname: string): boolean {
  return (PUBLIC_AUTH_PATHS as readonly string[]).includes(pathname.replace(/\/+$/, '') || '/');
}

// ---------------------------------------------------------------------------
// Reading a link
// ---------------------------------------------------------------------------

export const AUTH_LINK_TYPES = [
  'invite',
  'recovery',
  'signup',
  'email',
  'magiclink',
  'email_change',
] as const;
export type AuthLinkType = (typeof AUTH_LINK_TYPES)[number];

function asLinkType(value: string | null): AuthLinkType | null {
  return value !== null && (AUTH_LINK_TYPES as readonly string[]).includes(value)
    ? (value as AuthLinkType)
    : null;
}

export type AuthFailure =
  'link_expired' | 'link_invalid' | 'link_missing' | 'session_missing' | 'unexpected';

export const AUTH_FAILURES: readonly AuthFailure[] = [
  'link_expired',
  'link_invalid',
  'link_missing',
  'session_missing',
  'unexpected',
];

export type AuthLink =
  | { kind: 'token_hash'; tokenHash: string; type: AuthLinkType }
  | { kind: 'code'; code: string; type: AuthLinkType | null; flowId: string | null }
  | { kind: 'failed'; reason: AuthFailure };

/** Supabase's own error codes for a link that was good once and is not now. */
const EXPIRED_CODES = new Set(['otp_expired', 'flow_state_expired', 'flow_state_not_found']);

export function readAuthLink(url: URL): AuthLink {
  const params = url.searchParams;

  // Supabase redirects here with the reason when its own verification failed.
  const errorCode = params.get('error_code') ?? params.get('error');
  if (errorCode !== null) {
    return {
      kind: 'failed',
      reason: EXPIRED_CODES.has(errorCode) ? 'link_expired' : 'link_invalid',
    };
  }

  const tokenHash = params.get('token_hash');
  if (tokenHash !== null && tokenHash !== '') {
    const type = asLinkType(params.get('type'));
    return type === null
      ? { kind: 'failed', reason: 'link_invalid' }
      : { kind: 'token_hash', tokenHash, type };
  }

  const code = params.get('code');
  if (code !== null && code !== '') {
    return {
      kind: 'code',
      code,
      type: asLinkType(params.get('type')),
      flowId: params.get('sb_flow_id'),
    };
  }

  // Nothing readable: typically a link in the old shape, whose tokens were in
  // the #hash that never reaches a server.
  return { kind: 'failed', reason: 'link_missing' };
}

/** Where a verified link leads. */
export function destinationAfter(type: AuthLinkType | 'recovery_code' | null): string {
  if (type === 'invite') return '/auth/set-password?flow=invite';
  if (type === 'recovery' || type === 'recovery_code') return '/auth/set-password?flow=recovery';
  return '/';
}

export function errorPath(reason: AuthFailure): string {
  return `/auth/error?reason=${reason}`;
}

export function parseAuthFailure(value: string | null | undefined): AuthFailure {
  return (AUTH_FAILURES as readonly string[]).includes(value ?? '')
    ? (value as AuthFailure)
    : 'unexpected';
}

// ---------------------------------------------------------------------------
// Completing a link
// ---------------------------------------------------------------------------

interface AuthErrorLike {
  code?: string | undefined;
  status?: number | undefined;
  name?: string | undefined;
}

/** The slice of `supabase.auth` a link needs. The real client satisfies it. */
export interface LinkAuth {
  verifyOtp: (params: {
    token_hash: string;
    type: AuthLinkType;
  }) => Promise<{ error: AuthErrorLike | null }>;
  exchangeCodeForSession: (
    code: string,
    options?: { flowId?: string },
  ) => Promise<{ data: object | null; error: AuthErrorLike | null }>;
}

function failureFrom(error: AuthErrorLike): AuthFailure {
  if (error.code !== undefined && EXPIRED_CODES.has(error.code)) return 'link_expired';
  if (error.name === 'AuthRetryableFetchError' || (error.status ?? 0) >= 500) return 'unexpected';
  return 'link_invalid';
}

export type LinkOutcome = { ok: true; destination: string } | { ok: false; reason: AuthFailure };

export async function completeAuthLink(auth: LinkAuth, link: AuthLink): Promise<LinkOutcome> {
  try {
    if (link.kind === 'failed') return { ok: false, reason: link.reason };

    if (link.kind === 'token_hash') {
      const { error } = await auth.verifyOtp({ token_hash: link.tokenHash, type: link.type });
      if (error !== null) return { ok: false, reason: failureFrom(error) };
      return { ok: true, destination: destinationAfter(link.type) };
    }

    const { data, error } = await auth.exchangeCodeForSession(
      link.code,
      link.flowId === null ? undefined : { flowId: link.flowId },
    );
    if (error !== null) return { ok: false, reason: failureFrom(error) };
    // supabase-js returns redirectType at runtime without declaring it in the type.
    const redirectType =
      data !== null && 'redirectType' in data
        ? (data as { redirectType?: unknown }).redirectType
        : null;
    const recovery = link.type === 'recovery' || redirectType === 'recovery';
    return { ok: true, destination: destinationAfter(recovery ? 'recovery_code' : link.type) };
  } catch {
    return { ok: false, reason: 'unexpected' };
  }
}

// ---------------------------------------------------------------------------
// Choosing a password
// ---------------------------------------------------------------------------

export const PASSWORD_MIN_LENGTH = 8;
/** bcrypt, which Supabase Auth uses, reads only the first 72 bytes. */
export const PASSWORD_MAX_BYTES = 72;

export type PasswordProblem =
  'too_short' | 'too_long' | 'mismatch' | 'same_as_old' | 'weak' | 'session_missing' | 'unexpected';

export const PASSWORD_PROBLEMS: readonly PasswordProblem[] = [
  'too_short',
  'too_long',
  'mismatch',
  'same_as_old',
  'weak',
  'session_missing',
  'unexpected',
];

export function checkNewPassword(password: string, confirmation: string): PasswordProblem | null {
  if ([...password].length < PASSWORD_MIN_LENGTH) return 'too_short';
  if (new TextEncoder().encode(password).length > PASSWORD_MAX_BYTES) return 'too_long';
  if (password !== confirmation) return 'mismatch';
  return null;
}

export interface PasswordAuth {
  updateUser: (attributes: { password: string }) => Promise<{ error: AuthErrorLike | null }>;
}

export async function setNewPassword(
  auth: PasswordAuth,
  password: string,
  confirmation: string,
): Promise<{ ok: true } | { ok: false; problem: PasswordProblem }> {
  const invalid = checkNewPassword(password, confirmation);
  if (invalid !== null) return { ok: false, problem: invalid };

  try {
    const { error } = await auth.updateUser({ password });
    if (error === null) return { ok: true };
    if (error.code === 'same_password') return { ok: false, problem: 'same_as_old' };
    if (error.code === 'weak_password') return { ok: false, problem: 'weak' };
    if (
      error.name === 'AuthSessionMissingError' ||
      error.code === 'session_not_found' ||
      error.status === 401 ||
      error.status === 403
    ) {
      return { ok: false, problem: 'session_missing' };
    }
    return { ok: false, problem: 'unexpected' };
  } catch {
    return { ok: false, problem: 'unexpected' };
  }
}

export function parsePasswordProblem(value: string | null | undefined): PasswordProblem | null {
  return (PASSWORD_PROBLEMS as readonly string[]).includes(value ?? '')
    ? (value as PasswordProblem)
    : null;
}

// ---------------------------------------------------------------------------
// Asking for a reset
// ---------------------------------------------------------------------------

/**
 * The site's own origin, from the request that is asking.
 *
 * Only a host that looks like a host is accepted, and the reset link's
 * `redirectTo` still has to be on Supabase's allowed redirect list, so a forged
 * Host header cannot send a reset link anywhere else.
 */
export function requestOrigin(get: (name: string) => string | null): string | null {
  const host = (get('x-forwarded-host') ?? get('host') ?? '').split(',')[0]?.trim() ?? '';
  if (!/^[a-z0-9.-]+(:\d{1,5})?$/i.test(host)) return null;
  const forwarded = (get('x-forwarded-proto') ?? '').split(',')[0]?.trim();
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host);
  const protocol =
    forwarded === 'http' || forwarded === 'https' ? forwarded : local ? 'http' : 'https';
  return `${protocol}://${host}`;
}

export interface ResetAuth {
  resetPasswordForEmail: (
    email: string,
    options: { redirectTo: string },
  ) => Promise<{ error: AuthErrorLike | null }>;
}

/**
 * Asks Supabase to send a reset link, and answers the same whatever happens.
 *
 * An unknown address, a disabled account, a rate limit and a delivered e-mail
 * all end here as `sent`. Anything else would tell whoever types an address
 * whether it belongs to an account — the enumeration the sign-in form already
 * refuses (Doc 2 section 19.2).
 */
export async function requestPasswordReset(
  auth: ResetAuth,
  email: string,
  redirectTo: string,
): Promise<'sent'> {
  const address = email.trim();
  if (address === '' || !address.includes('@')) return 'sent';
  try {
    await auth.resetPasswordForEmail(address, { redirectTo });
  } catch {
    // The same answer, deliberately.
  }
  return 'sent';
}

// ---------------------------------------------------------------------------
// Signing in
// ---------------------------------------------------------------------------

/**
 * Why a sign-in failed, as far as the person may be told.
 *
 * Two answers only. A wrong address and a wrong password stay one answer, so
 * the form cannot say who has an account (Doc 2 section 19.2). Supabase Auth's
 * throttle is the other: it answers 429 `over_request_rate_limit` per source
 * address whatever the account, so saying so reveals nothing about anybody —
 * and a person told "wrong password" while throttled types it again, which
 * keeps them throttled.
 */
export type SignInProblem = 'invalid' | 'rate_limited';

export function signInProblem(error: AuthErrorLike): SignInProblem {
  return error.status === 429 || error.code === 'over_request_rate_limit'
    ? 'rate_limited'
    : 'invalid';
}

export function parseSignInProblem(value: string | null | undefined): SignInProblem | null {
  if (value === undefined || value === null) return null;
  return value === 'rate_limited' ? 'rate_limited' : 'invalid';
}

// ---------------------------------------------------------------------------
// What a person reads
// ---------------------------------------------------------------------------

export const SIGN_IN_PROBLEM_MESSAGES: Record<SignInProblem, string> = {
  invalid: 'שם משתמש או סיסמה שגויים.',
  rate_limited: 'בוצעו יותר מדי ניסיונות כניסה. נסו שוב בעוד מספר דקות.',
};

export const AUTH_FAILURE_MESSAGES: Record<AuthFailure, string> = {
  link_expired:
    'תוקף הקישור פג או שכבר נעשה בו שימוש. אפשר לבקש קישור חדש לאיפוס סיסמה, או לבקש מהמשרד הזמנה חדשה.',
  link_invalid:
    'הקישור אינו תקין או שכבר נעשה בו שימוש. אפשר לבקש קישור חדש לאיפוס סיסמה, או לבקש מהמשרד הזמנה חדשה.',
  link_missing:
    'לא ניתן היה לקרוא את הקישור. פתחו את הקישור המלא מתוך הדוא״ל, או בקשו קישור חדש לאיפוס סיסמה.',
  session_missing: 'כדי לקבוע סיסמה יש לפתוח את הקישור שנשלח אליכם בדוא״ל.',
  unexpected: 'אירעה תקלה בעת אימות הקישור. נסו שוב בעוד מספר דקות.',
};

export const PASSWORD_PROBLEM_MESSAGES: Record<PasswordProblem, string> = {
  too_short: `הסיסמה צריכה להכיל לפחות ${String(PASSWORD_MIN_LENGTH)} תווים.`,
  too_long: 'הסיסמה ארוכה מדי. בחרו סיסמה קצרה יותר.',
  mismatch: 'שתי הסיסמאות שהוזנו אינן זהות.',
  same_as_old: 'הסיסמה החדשה זהה לסיסמה הקודמת. בחרו סיסמה אחרת.',
  weak: 'הסיסמה חלשה מדי. בחרו סיסמה ארוכה ומגוונת יותר.',
  session_missing: 'תוקף ההתחברות מהקישור פג. פתחו שוב את הקישור מהדוא״ל או בקשו קישור חדש.',
  unexpected: 'שמירת הסיסמה נכשלה. נסו שוב בעוד מספר דקות.',
};

export const RESET_REQUESTED_MESSAGE =
  'אם הכתובת רשומה במערכת, נשלח אליה קישור לאיפוס סיסמה. הקישור תקף לזמן מוגבל.';
