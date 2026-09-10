import type { CustomerUserSummary } from '@argaman/api-client';

/**
 * Which branches a colleague can see.
 *
 * The account owner holds exactly one authority over their organisation's
 * users, and it is this one: `customer_user_site_access` / manage. They cannot
 * disable an account, cannot change a role and cannot create a person — those
 * belong to Argaman, or to an identity service that has no endpoint at all. So
 * this file works out one thing, the set of sites, and the screen says plainly
 * that the rest is a telephone call to the office.
 *
 * An account owner's own list is empty by design rather than by omission: they
 * reach every site under the customer through the customer itself, and the
 * server refuses an attempt to give them rows, because a list would imply the
 * list is what decides.
 */

/** True when this person reaches every site without any access row. */
export function reachesEverySite(user: CustomerUserSummary): boolean {
  return user.role === 'primary_account_owner';
}

/** Adds or removes one site from a chosen set. */
export function toggleSite(chosen: readonly string[], siteId: string): string[] {
  return chosen.includes(siteId) ? chosen.filter((id) => id !== siteId) : [...chosen, siteId];
}

/**
 * Whether the chosen set differs from what the person already has.
 *
 * Order is not a difference: the server returns the list sorted by site name
 * and stores it as a set, so a screen that re-sends the same sites in another
 * order would write an audit entry describing a change that did not happen.
 */
export function accessChanged(current: readonly string[], chosen: readonly string[]): boolean {
  if (current.length !== chosen.length) return true;
  const held = new Set(current);
  return chosen.some((id) => !held.has(id));
}
