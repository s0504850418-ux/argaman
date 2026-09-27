/**
 * Noticing, mid-shift, that the server has ended this session.
 *
 * The identity is resolved at launch, on a regained connection and when a
 * screen asks (`session.tsx`). Between those moments a session can end
 * somewhere else — "sign out of every device" from the office computer, a
 * password changed on the web, an account disabled — and the API refuses the
 * token on its very next request (`server-core/src/session.ts`). Before this,
 * the phone did not act on that refusal: screens showed an error and the sync
 * queue waited, until supabase-js next tried to refresh the token and was
 * refused too, up to half an hour later.
 *
 * This watches every API response for the two codes that mean the session or
 * the account is gone, and asks the provider to resolve the identity again.
 * It does not sign out by itself: the provider asks `GET /me`, and the
 * server's answer there decides — a refusal signs out, and the offline
 * provider then seals the unsent work rather than wiping it (DECISIONS.md
 * §22, §23). One stray response can therefore never sign anybody out.
 *
 * `GET /me` itself is not watched: its refusal is already the provider's
 * answer, and re-resolving on it would ask again forever.
 */

const SESSION_ENDED_CODES = new Set(['UNAUTHENTICATED', 'ACCOUNT_DISABLED']);

function isIdentityCheck(input: string | URL | Request): boolean {
  const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  try {
    return new URL(href).pathname.replace(/\/+$/, '').endsWith('/me');
  } catch {
    return false;
  }
}

export function refusalAwareFetch(
  base: () => typeof globalThis.fetch,
  onSessionRefused: () => void,
): typeof globalThis.fetch {
  return async (input, init) => {
    const response = await base()(input, init);
    if (response.status !== 401 && response.status !== 403) return response;
    if (isIdentityCheck(input)) return response;

    try {
      const body = (await response.clone().json()) as { error?: { code?: unknown } } | null;
      const code = body?.error?.code;
      if (typeof code === 'string' && SESSION_ENDED_CODES.has(code)) onSessionRefused();
    } catch {
      // Not the API's envelope; nothing to decide on.
    }
    return response;
  };
}
