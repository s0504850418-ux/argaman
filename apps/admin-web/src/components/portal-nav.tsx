import Link from 'next/link';

import type { CurrentCustomerUser } from '@argaman/api-client';

import { MENU_LINK_CLASS, SignOutForms } from '@/components/shell';
import { CUSTOMER_USER_ROLE_LABELS } from '@/lib/labels';
import { portalNavigationFor } from '@/lib/portal-navigation';

/**
 * The customer portal's menu.
 *
 * Nothing here decides what is allowed — the API refuses a request the matrix
 * forbids, and RLS refuses it again — so the list only hides what would be
 * refused. Which items a site employee is shown, and the category each sits
 * under, are in `lib/portal-navigation.ts`.
 *
 * Laid out as the staff menu is (owner instruction, 2026-09-27, evening):
 * each category heading is a link to its hub, or for "הבית" to the portal's
 * home, with its items listed under it.
 *
 * Rendered twice per screen — in the sidebar and in the phone menu — and
 * defined once, here.
 */
export function PortalNavLinks({
  customer,
  owner,
}: {
  customer: CurrentCustomerUser | null;
  owner: boolean;
}) {
  return (
    <>
      {portalNavigationFor(owner).map((group) => (
        <div key={group.key} className="mb-4">
          <Link
            href={group.href}
            className="mb-1 block px-3 text-xs font-medium text-neutral-500 dark:text-neutral-400"
          >
            {group.title}
          </Link>
          <ul className="space-y-0.5">
            {group.items.map((item) => (
              <li key={item.href}>
                <Link href={item.href} className={MENU_LINK_CLASS}>
                  {item.label}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}

      {customer === null ? null : <SignOutForms />}
    </>
  );
}

/** "Name · role", or the fact that there is none. */
export function portalIdentity(customer: CurrentCustomerUser | null): string {
  return customer === null
    ? 'לא מזוהה'
    : `${customer.full_name} · ${CUSTOMER_USER_ROLE_LABELS[customer.role]}`;
}
