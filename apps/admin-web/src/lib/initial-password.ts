/**
 * The one-time display of a management-issued initial password
 * (DECISIONS.md §8, round 2b item 6).
 *
 * Why a cookie and not the URL: the password must be shown to the owner once
 * and exist nowhere afterwards, and a URL is the one place it would outlive
 * the moment — request logs, browser history, the proxy's access log all keep
 * URLs. So the server action that received the password from the API puts it
 * in a cookie that is httpOnly (no script in this app or any extension reads
 * it), `SameSite=Strict`, scoped to the employees page's path, and gone in
 * five minutes or when the owner says they have passed it on — exactly the
 * arrangement the MFA recovery codes already use (`lib/mfa-flow.ts`). The
 * page render reads it; the "העברתי את הסיסמה לעובד" action deletes it.
 *
 * Free of Next and of `@/` imports, so pages and tests run the same code.
 */

export const INITIAL_PASSWORD_COOKIE = 'argaman_initial_password';
export const INITIAL_PASSWORD_COOKIE_SECONDS = 300;
export const EMPLOYEES_PATH = '/employees';

/** The username domain DECISIONS.md §8 fixes: an identifier, not a mailbox. */
export const INITIAL_PASSWORD_DOMAIN = 'argaman-business.co.il';

/** The typed first name, as the username local part — or null when it cannot be one. */
export function usernameLocalPart(typed: string): string | null {
  const latin = typed.trim().toLowerCase();
  return /^[a-z][a-z0-9.-]{0,63}$/.test(latin) ? latin : null;
}

export function usernameFor(localPart: string): string {
  return `${localPart}@${INITIAL_PASSWORD_DOMAIN}`;
}

export interface IssuedPassword {
  /** The employee's display name, for the heading. */
  fullName: string;
  /** The username the employee signs in with. */
  username: string;
  /** The password itself. Exists only in the short-lived cookie and on the screen. */
  password: string;
}

export function serializeIssuedPassword(issued: IssuedPassword): string {
  return encodeURIComponent(
    JSON.stringify({ n: issued.fullName, u: issued.username, p: issued.password }),
  );
}

/** The issued password a cookie holds, or null if it holds anything else. */
export function parseIssuedPassword(value: string | undefined): IssuedPassword | null {
  if (value === undefined || value === '') return null;
  try {
    const parsed = JSON.parse(decodeURIComponent(value)) as {
      n?: unknown;
      u?: unknown;
      p?: unknown;
    };
    if (
      typeof parsed.n !== 'string' ||
      typeof parsed.u !== 'string' ||
      typeof parsed.p !== 'string' ||
      parsed.p === ''
    ) {
      return null;
    }
    return { fullName: parsed.n, username: parsed.u, password: parsed.p };
  } catch {
    return null;
  }
}

export function initialPasswordCookieOptions(secure: boolean) {
  return {
    httpOnly: true,
    secure,
    sameSite: 'strict' as const,
    path: EMPLOYEES_PATH,
    maxAge: INITIAL_PASSWORD_COOKIE_SECONDS,
  };
}
