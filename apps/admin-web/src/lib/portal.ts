import type { CurrentCustomerUser } from '@argaman/api-client';
import { asCustomer } from '@argaman/client-core';

import { currentActor } from '@/lib/actor';

/**
 * The customer portal's own two helpers.
 *
 * Everything else the portal works out — who may decide, what a charge covers,
 * where a notification leads — is in `@argaman/client-core`, shared with the
 * mobile portal so the two surfaces cannot answer differently.
 */

/** The signed-in customer, or null for staff and for an unresolved session. */
export async function currentCustomer(): Promise<CurrentCustomerUser | null> {
  return asCustomer(await currentActor());
}

/**
 * One change id per rendered form.
 *
 * Generated when the page renders and carried as a hidden field, so a retried
 * submission — a double click, a browser resubmitting after a timeout —
 * reaches the server as the same request it may already have processed, and
 * not as a second ticket, a second emergency or a second decision. The mobile
 * portal holds the same id in a `useMemo` for the life of its screen; here the
 * rendered page is the screen.
 */
export function newChangeId(): string {
  return crypto.randomUUID();
}

/** Every portal route, so a moved prefix is one edit. */
export const PORTAL = '/portal';
