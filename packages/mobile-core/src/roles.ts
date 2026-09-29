import type { CurrentActor } from '@argaman/api-client';
import { densityProfiles } from '@argaman/design-tokens';
import type { DensityProfile } from '@argaman/design-tokens';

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
 * The density profile a role's screens render at (owner instruction,
 * 2026-09-28, part A item 3): a customer gets the portal profile, and every
 * staff role on a phone — the technicians, the owner, the office — gets the
 * field profile's large targets. The office profile is the desktop's; no
 * phone renders it. Null — nothing resolved yet — reads as field, so the
 * sign-in and splash screens are already at touch size.
 */
export function profileFor(actor: CurrentActor | null): DensityProfile {
  if (actor?.actor_type === 'customer_user') return densityProfiles.portal;
  return densityProfiles.field;
}

/**
 * Whether the signed-in account must choose a new password before anything
 * else (DECISIONS.md section 8): true while it still holds a
 * management-issued initial password. The landing and every surface gate
 * send it to the choose-password screen, so no screen of any surface opens
 * first. A customer, and every account on an older server, reads false.
 */
export function mustChoosePassword(actor: CurrentActor | null): boolean {
  return actor?.actor_type === 'employee' && actor.must_change_password === true;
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
