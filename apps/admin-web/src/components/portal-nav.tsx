import Link from 'next/link';
import { ChevronDown } from 'lucide-react';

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
import { listSos } from '@argaman/api-client';

import { RedDot } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { portalNavigationFor } from '@/lib/portal-navigation';

/**
 * The customer portal's menu.
 *
 * Nothing here decides what is allowed — the API refuses a request the matrix
 * forbids, and RLS refuses it again — so the list only hides what would be
 * refused. Which items a site employee is shown, and the category each sits
 * under, are in `lib/portal-navigation.ts`.
 *
 * Laid out as the staff menu is: each category is a `<details>` closed as
 * delivered, the current screen's category alone open; the heading text
 * inside the summary stays a link to its hub with its lucide icon — never an
 * emoji — and the item of the screen being rendered is marked in sky.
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

  // The red dot (finding 8, 2026-10-01): the customer's own open emergency.
  const hasOpenSos = await listSos(serverApiClient(), { open_only: true })
    .then((page) => page.items.length > 0)
    .catch(() => false);

  return (
    <>
      {portalNavigationFor(owner).map((group) => {
        // "בית" is a button and "התראות" a main row of its own — neither is
        // a heading with children (fix run 2026-10-01, findings 5 and 9).
        if (group.key === 'home' || group.key === 'notifications') {
          const label = group.key === 'home' ? 'בית' : 'התראות';
          const active = group.key === 'home' ? path === '/portal' : isActivePath(path, group.href);
          return (
            <Link
              key={group.key}
              href={group.href}
              aria-current={active ? 'page' : undefined}
              className={`mb-2 flex items-center gap-2 ${
                active ? MENU_LINK_ACTIVE_CLASS : MENU_LINK_CLASS
              }`}
            >
              <CategoryIcon category={group.key} />
              {label}
            </Link>
          );
        }
        // "/portal" is the home screen alone, not every portal address; the
        // category is also open on its own hub page.
        const isActiveCategory =
          group.items.some((item) =>
            item.href === '/portal' ? path === '/portal' : isActivePath(path, item.href),
          ) || isActivePath(path, `/portal/areas/${group.key}`);
        return (
          <details key={group.key} open={isActiveCategory} className="group/cat mb-2">
            <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md px-3 py-1.5 font-heading text-xs font-bold text-muted hover:text-ink [&::-webkit-details-marker]:hidden">
              <CategoryIcon category={group.key} />
              <Link href={group.href} className="hover:underline">
                {group.title}
              </Link>
              <ChevronDown
                aria-hidden="true"
                size={14}
                className="ms-auto shrink-0 text-placeholder transition-transform group-open/cat:rotate-180"
              />
            </summary>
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
                    <span className="flex items-center gap-2">
                      {item.label}
                      {hasOpenSos && item.href === '/portal/sos' ? <RedDot /> : null}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </details>
        );
      })}

      {customer === null ? null : (
        <>
          <SidebarUser
            name={customer.full_name}
            role={CUSTOMER_USER_ROLE_LABELS[customer.role]}
            href="/portal/profile"
          />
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
