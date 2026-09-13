import type { CurrentActor } from '@argaman/api-client';

/**
 * Which surface of the one mobile application a signed-in identity lands on.
 *
 * DECISIONS.md section 18: one role-aware application, and the role decides
 * the navigation. The field surface is the technician's day with the encrypted
 * offline layer behind it; the portal is the customer's; the staff surface is
 * what management and the office get on a phone until the hands-on review says
 * what they need there.
 *
 * Nothing here is a security boundary. The permission matrix decides what a
 * request is allowed, at the API and again in the database, whichever screen
 * sent it. This decides only what is offered.
 */
export type MobileSurface = 'field' | 'portal' | 'staff';

export function surfaceFor(actor: CurrentActor): MobileSurface {
  if (actor.actor_type === 'customer_user') return 'portal';

  switch (actor.role) {
    case 'technician':
    case 'senior_technician':
      // A senior technician does field work and receives escalations, so they
      // are a field role: the day view, the queue, the cache.
      return 'field';
    case 'owner_admin':
    case 'office_staff':
      return 'staff';
  }
}

/** The route the surface lives under. */
export function surfacePath(surface: MobileSurface): `/${MobileSurface}` {
  return `/${surface}`;
}

/**
 * Whether the offline layer may be initialised for this identity.
 *
 * True for a field role and nothing else. A customer, the office and the owner
 * never open the encrypted store, never start the sync engine and never
 * subscribe to connectivity: the most failure-prone part of the application is
 * confined to the one role that needs it (DECISIONS.md section 18). Null — no
 * identity resolved yet — is not a field role.
 */
export function offlineEnabledFor(actor: CurrentActor | null): boolean {
  return actor !== null && surfaceFor(actor) === 'field';
}
