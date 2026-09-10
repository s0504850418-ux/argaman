import type { CurrentActor, CurrentCustomerUser } from '@argaman/api-client';

/**
 * Which of the two customer roles is holding the phone.
 *
 * The interface hides what a role may not do, and the API refuses it a second
 * time — the matrix is enforced there and again in RLS, so nothing here is a
 * security boundary. What it buys is honesty: a site employee is never shown a
 * balance button that would answer with a refusal, because the one thing the
 * customer half of the matrix withholds from them is money.
 *
 * An employee signing in here is not an error either. `GET /me` resolves the
 * identity, and staff have accounts; they simply have no customer scope, so the
 * screens say so rather than showing empty lists that look like missing data.
 */

/** The actor as a customer, or null when staff signed in to the customer app. */
export function asCustomer(actor: CurrentActor | null): CurrentCustomerUser | null {
  return actor !== null && actor.actor_type === 'customer_user' ? actor : null;
}

/** The role that may approve spend, read charges, and manage colleagues. */
export function isAccountOwner(actor: CurrentActor | null): boolean {
  return asCustomer(actor)?.role === 'primary_account_owner';
}

/**
 * What a site employee is told where an account-owner screen would be.
 *
 * One wording, so the same sentence appears on finance, on the plan, on the
 * approval queue and on the colleague list rather than four near-misses.
 */
export const ACCOUNT_OWNER_ONLY =
  'האזור הזה פתוח לבעל החשבון הראשי בלבד. פנו לבעל החשבון בארגון שלכם.';

/** What staff are told when they reach a screen that has no meaning for them. */
export const CUSTOMER_APP_ONLY = 'החשבון הזה שייך לצוות ארגמן, ולא ללקוח. השתמשו במערכת הניהול.';
