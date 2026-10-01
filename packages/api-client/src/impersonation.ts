import type { ApiClient, RequestOptions } from './client.ts';

/**
 * Display mode — "הצגה כ…" (finding 20, owner approval 2026-10-01).
 *
 * The server is the authority: `startDisplayMode` validates the target,
 * audits the entry and returns the exact header to send; every request that
 * carries it is re-checked against the DISPLAYED user's permissions, and a
 * caller who is not an authenticated owner is refused outright. The mode
 * lives only as long as the owner's own session.
 */

export type DisplayUserType = 'employee' | 'customer_user';

export interface DisplayedUser {
  user_type: DisplayUserType;
  id: string;
  full_name: string;
  role: string;
  /** A demonstration customer's user: writable even in production. */
  is_demo: boolean;
}

export interface DisplayModeGrant {
  /** The header name to send, e.g. X-Display-As. */
  header: string;
  /** Its value, composed by the server. */
  value: string;
  displayed_user: DisplayedUser;
}

export async function startDisplayMode(
  client: ApiClient,
  body: { user_type: DisplayUserType; user_id: string },
  options: RequestOptions = {},
): Promise<DisplayModeGrant> {
  const response = await client.post<DisplayModeGrant>('/impersonation/start', body, options);
  return response.data;
}

export async function stopDisplayMode(
  client: ApiClient,
  body: { user_type: DisplayUserType; user_id: string },
  options: RequestOptions = {},
): Promise<void> {
  await client.post('/impersonation/stop', body, options);
}
