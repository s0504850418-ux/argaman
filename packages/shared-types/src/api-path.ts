/**
 * Where the API lives, and how a request finds its route. One definition for
 * the clients that build the base URL and the Edge Function that reads it.
 *
 * The API is a single Supabase Edge Function named `api`. Supabase serves a
 * function at `<project url>/functions/v1/<function name>`, so the base URL
 * every client is given is `<project url>/functions/v1/api`, and a client
 * request to `/me` becomes `<project url>/functions/v1/api/me`.
 *
 * Inside the function, Supabase delivers that request with the pathname
 * `/api/me`: the function name stays, `/functions/v1` does not. Supabase's own
 * routing guide says so — "paths should always be prefixed with the function
 * name" — and its framework examples set the base path to `/<function name>`.
 *
 * QA finding B1: the documented base URL was `<project url>/functions/v1`, one
 * segment short, which sends every request to a function named after its route;
 * and the function stripped only `/functions/v1/api` and `/api/v1`, neither of
 * which a hosted request carries, so even the right base URL produced a 404 on
 * every route, `/ready` included.
 */

export const API_FUNCTION_NAME = 'api';

/** The path, after the project URL, that every API base URL ends with. */
export const API_BASE_PATH = `/functions/v1/${API_FUNCTION_NAME}`;

/** Whether a configured base URL points at the API function, and not one segment short of it. */
export function isApiBaseUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.search !== '' || url.hash !== '') return false;
  const pathname = url.pathname.replace(/\/+$/, '');
  return pathname.endsWith(API_BASE_PATH);
}

/**
 * The route a request is for, whichever way it reached the function.
 *
 *   * `/api/me`                — hosted Supabase and `supabase functions serve`
 *   * `/api/v1/me`             — the same, with the contract's version prefix
 *   * `/functions/v1/api/me`   — a proxy that forwards the full public path
 *   * `/api/v1/me`, `/me`      — direct calls, as the test harness makes them
 *
 * all become `/me`. Only whole segments are removed, so a route that merely
 * begins with the same letters is never touched.
 */
export function routePathFromFunctionPath(pathname: string): string {
  let path = pathname;
  const strip = (segment: string): void => {
    if (path === segment) path = '/';
    else if (path.startsWith(`${segment}/`)) path = path.slice(segment.length);
  };
  strip('/functions/v1');
  strip(`/${API_FUNCTION_NAME}`);
  strip('/v1');
  return path === '' ? '/' : path;
}
