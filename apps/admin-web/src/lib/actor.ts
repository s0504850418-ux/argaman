import { cache } from 'react';

import { ApiClientError, getMe } from '@argaman/api-client';
import type { CurrentActor, CurrentEmployee } from '@argaman/api-client';
import type { EmployeeRole } from '@argaman/shared-types';

import { serverApiClient } from '@/lib/api';

/**
 * Who is signed in, as the server resolved it.
 *
 * A Supabase token says which identity is calling and nothing else, so the
 * role comes from `GET /me` rather than from anything the browser holds. The
 * interface uses it to decide what to *offer* — a finance link is not shown to
 * a technician — and never to decide what is *allowed*. The permission matrix
 * decides that, at the API and again in the database, and it would refuse the
 * same request whether or not a link to it was on the screen.
 *
 * Wrapped in React's `cache`, which memoises **within one server request and
 * no further**: the layout, the template and the page all ask who is signed
 * in, and they get one `GET /me` between them rather than three. Nothing
 * survives the request — the next one asks again — so this is not a session
 * cache and cannot serve one caller another caller's identity.
 */
export const currentActor = cache(async (): Promise<CurrentActor | null> => {
  const client = serverApiClient();
  try {
    return await getMe(client);
  } catch (error) {
    /*
     * A refusal is an answer: no session, or an identity the API does not
     * recognise. The proxy (src/proxy.ts) sends an unauthenticated caller to
     * the sign-in page; a recognised token with no matching record is a real
     * problem, but not one this screen can solve, so the shell renders
     * without a name rather than crashing.
     *
     * A failure is not an answer. On 2026-09-23 the API answered /me with a
     * 500 for a moment (the database's connection ceiling, PERFORMANCE.md
     * §2), and a customer who had just signed in was shown the staff
     * dashboard as "unidentified" instead of their portal. One more try,
     * a beat later, is the difference between a blip and a wrong screen.
     */
    if (!isMomentary(error)) return null;
    await new Promise((resolve) => setTimeout(resolve, 400));
    try {
      return await getMe(client);
    } catch {
      return null;
    }
  }
});

/** A network fault or a server-side failure: the kind of error that passes. */
function isMomentary(error: unknown): boolean {
  if (!(error instanceof ApiClientError)) return false;
  return error.code === 'NETWORK_ERROR' || error.status >= 500;
}

/** The staff half of the identity, or null for anybody else. */
export function asEmployee(actor: CurrentActor | null): CurrentEmployee | null {
  return actor !== null && actor.actor_type === 'employee' ? actor : null;
}

/** True when the signed-in employee holds one of these roles. */
export function hasRole(actor: CurrentActor | null, roles: readonly EmployeeRole[]): boolean {
  const employee = asEmployee(actor);
  return employee !== null && roles.includes(employee.role);
}
