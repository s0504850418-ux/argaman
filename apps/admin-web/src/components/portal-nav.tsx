import Link from 'next/link';

import type { CurrentCustomerUser } from '@argaman/api-client';

import { CategoryIcon } from '@/components/nav-icons';
import {
  MENU_LINK_ACTIVE_CLASS,
  MENU_LINK_CLASS,
  SidebarUser,
  SignOutForms,
} from '@/components/shell';
import { currentPath, isActivePath } from '@/lib/current-path';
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
 * Laid out as the staff menu is: each category heading is a link to its hub
 * with its lucide icon — never an emoji — and the item of the screen being
 * rendered is marked in sky.
 *
 * Rendered twice per screen — in the sidebar and in the phone menu — and
 * defined once, here.
 */
export async function PortalNavLinks({
  customer,
  owner,
}: {
  customer: CurrentCustomerUser | null;
  owner: boolean;
}) {
  const path = await currentPath();

  return (
    <>
      {portalNavigationFor(owner).map((group) => (
        <div key={group.key} className="mb-4">
          <Link
            href={group.href}
            className="mb-1 flex items-center gap-2 px-3 font-heading text-xs font-bold text-muted hover:text-ink"
          >
            <CategoryIcon category={group.key} />
            {group.title}
          </Link>
          <ul className="space-y-0.5">
            {group.items.map((item) => (
              <li key={item.href}>
                <Link
                  href={item.href}
                  aria-current={
                    isActivePath(path, item.href) && item.href !== '/portal'
                      ? 'page'
                      : path === '/portal' && item.href === '/portal'
                        ? 'page'
                        : undefined
                  }
                  className={
                    item.href === '/portal'
                      ? path === '/portal'
                        ? MENU_LINK_ACTIVE_CLASS
                        : MENU_LINK_CLASS
                      : isActivePath(path, item.href)
                        ? MENU_LINK_ACTIVE_CLASS
                        : MENU_LINK_CLASS
                  }
                >
                  {item.label}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}

      {customer === null ? null : (
        <>
          <SidebarUser name={customer.full_name} role={CUSTOMER_USER_ROLE_LABELS[customer.role]} />
          <SignOutForms />
        </>
      )}
    </>
  );
}

/** "Name · role", or the fact that there is none. */
export function portalIdentity(customer: CurrentCustomerUser | null): string {
  return customer === null
    ? 'לא מזוהה'
    : `${customer.full_name} · ${CUSTOMER_USER_ROLE_LABELS[customer.role]}`;
}
