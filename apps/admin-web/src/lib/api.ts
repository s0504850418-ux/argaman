import { ApiClient } from '@argaman/api-client';

import { displayModeState } from '@/lib/display-mode';
import { publicEnv } from '@/lib/env';
import { currentAccessToken } from '@/lib/supabase/server';

/**
 * The API client for server-side rendering.
 *
 * Every page reads through this, so the browser never talks to the API
 * directly and the access token never leaves the server. The token is fetched
 * per request rather than captured, because the proxy may have refreshed
 * it since the last one.
 */
export function serverApiClient(): ApiClient {
  return new ApiClient({
    baseUrl: publicEnv().NEXT_PUBLIC_API_BASE_URL,
    getAccessToken: () => currentAccessToken(),
    // Display mode (finding 20): with the cookie set, every page and action
    // reads and writes as the displayed user — and the server re-checks the
    // owner behind it on every request.
    extraHeaders: async () => {
      const mode = await displayModeState();
      return mode === null ? {} : { 'X-Display-As': mode.value };
    },
  });
}

/**
 * The owner's own client, display mode ignored.
 *
 * For the two acts that must come from the owner himself whatever is
 * displayed: entering display mode (the server refuses a start made as the
 * mask) and leaving it.
 */
export function ownerApiClient(): ApiClient {
  return new ApiClient({
    baseUrl: publicEnv().NEXT_PUBLIC_API_BASE_URL,
    getAccessToken: () => currentAccessToken(),
  });
}

/**
 * An API client for a token the caller already holds.
 *
 * For the one moment the per-request memo is the wrong answer: right after a
 * second factor is verified inside a server action, the session in the cookie
 * is a new, `aal2` one, and the next API call must carry it rather than the
 * token read earlier in the same request.
 */
export function apiClientWithToken(accessToken: string): ApiClient {
  return new ApiClient({
    baseUrl: publicEnv().NEXT_PUBLIC_API_BASE_URL,
    getAccessToken: () => accessToken,
  });
}
