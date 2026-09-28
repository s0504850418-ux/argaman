import { ApiClientError } from '@argaman/api-client';

/**
 * Turning anything thrown into something a person can read.
 *
 * An `ApiClientError` already carries a message the contract declares safe to
 * show an end user (API_CONTRACTS.md section 2), in Hebrew, written for the
 * situation — so it is shown as-is rather than replaced with a generic line
 * that would throw away the one useful thing about it.
 *
 * Anything else is an unexpected failure, and its text could be an internal
 * detail or a stack fragment, so it is replaced. The original still reaches
 * the console for a developer.
 */
export function displayMessage(error: unknown): string {
  if (error instanceof ApiClientError) return error.message;
  // The offline cache's own refusal (`@argaman/offline-core`, field-cache.ts):
  // already in the phone's words, and never a server error.
  if (error instanceof Error && error.name === 'NotOnThisPhoneError') return error.message;
  return 'אירעה שגיאה בלתי צפויה. נסו שוב.';
}

/** The request id, when there is one. What a support call is traced by. */
export function errorReference(error: unknown): string | null {
  return error instanceof ApiClientError ? (error.requestId ?? null) : null;
}

/**
 * Whether the failure means the session is no longer usable.
 *
 * Both codes are answered the same way — sign out and ask again — because
 * neither can be recovered from on the device: the token is gone, or the
 * account behind it was disabled while the app still held a valid token.
 */
export function isSessionEnded(error: unknown): boolean {
  return (
    error instanceof ApiClientError &&
    (error.code === 'UNAUTHENTICATED' || error.code === 'ACCOUNT_DISABLED')
  );
}

/** Whether the failure was the network rather than the request. */
export function isOffline(error: unknown): boolean {
  return error instanceof ApiClientError && error.code === 'NETWORK_ERROR';
}

/**
 * What a failed sign-in tells the person.
 *
 * One message for every wrong address or password, so the form cannot say who
 * has an account (Doc 2 section 19.2). Supabase Auth's throttle — 429
 * `over_request_rate_limit`, per source address whatever the account — is
 * said as such: it reveals nobody, and "wrong password" would only send the
 * person to type it again and stay throttled.
 */
export function signInFailureMessage(error: {
  status?: number | undefined;
  code?: string | undefined;
}): string {
  if (error.status === 429 || error.code === 'over_request_rate_limit') {
    return 'בוצעו יותר מדי ניסיונות כניסה. נסו שוב בעוד מספר דקות.';
  }
  return 'הפרטים שהוזנו אינם נכונים.';
}
