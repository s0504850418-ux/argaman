import { cache } from 'react';

import { getMe } from '@argaman/api-client';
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
  try {
    return await getMe(serverApiClient());
  } catch {
    // No session, or an identity the API does not recognise. The proxy (src/proxy.ts)
    // sends an unauthenticated caller to the sign-in page; a recognised token
    // with no matching record is a real problem, but not one this screen can
    // solve, so the shell renders without a name rather than crashing.
    return null;
  }
});

/** The staff half of the identity, or null for anybody else. */
export function asEmployee(actor: CurrentActor | null): CurrentEmployee | null {
  return actor !== null && actor.actor_type === 'employee' ? actor : null;
}

/** True when the signed-in employee holds one of these roles. */
export function hasRole(actor: CurrentActor | null, roles: readonly EmployeeRole[]): boolean {
  const employee = asEmployee(actor);
  return employee !== null && roles.includes(employee.role);
}
