/**
 * Which browser origins may read the API's responses.
 *
 * None, unless named (QA low finding 1). No browser calls this API today: the
 * web application calls it from its server — the session is an httpOnly cookie
 * and the token never reaches the page — and the mobile app is not a browser.
 * CORS governs only what a script on some other web page may read, so the
 * default is to let no page read anything, rather than the `*` the function
 * used to send whenever `ALLOWED_ORIGIN` was unset.
 *
 * `ALLOWED_ORIGIN` takes a comma-separated list of exact origins
 * (`https://app.example.com`). A request from a listed origin gets that origin
 * back — never a wildcard, and never an origin that was not listed. A `*`, or
 * anything that is not a bare origin, is ignored rather than trusted.
 *
 * Server-to-server calls and the mobile app send no `Origin` and are unaffected
 * either way.
 */

const BASE_HEADERS: Readonly<Record<string, string>> = {
  'Access-Control-Allow-Headers': 'authorization, content-type, idempotency-key',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  // Without this a browser cannot read Retry-After off a 429 at all.
  'Access-Control-Expose-Headers': 'Retry-After',
  'Access-Control-Max-Age': '86400',
  // The allowed origin depends on the request, so a cache must not share it.
  Vary: 'Origin',
};

/** The exact origins in an `ALLOWED_ORIGIN` value; anything else is dropped. */
export function parseAllowedOrigins(value: string | undefined | null): readonly string[] {
  if (value === undefined || value === null) return [];
  const origins: string[] = [];
  for (const candidate of value.split(',').map((part) => part.trim())) {
    if (candidate === '' || candidate === '*') continue;
    let url: URL;
    try {
      url = new URL(candidate);
    } catch {
      continue;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') continue;
    // A bare origin only: `https://host[:port]`, no path, query or credentials.
    if (url.origin !== candidate) continue;
    if (!origins.includes(url.origin)) origins.push(url.origin);
  }
  return origins;
}

/** The CORS headers for one request. */
export function corsHeadersFor(
  requestOrigin: string | null,
  allowedOrigins: readonly string[],
): Record<string, string> {
  if (requestOrigin !== null && allowedOrigins.includes(requestOrigin)) {
    return { ...BASE_HEADERS, 'Access-Control-Allow-Origin': requestOrigin };
  }
  return { ...BASE_HEADERS };
}
