import Link from 'next/link';
import { ChevronDown, Search } from 'lucide-react';

import { listSos } from '@argaman/api-client';
import type { CurrentEmployee } from '@argaman/api-client';
import { employeePermissionScope } from '@argaman/shared-types';

import { CategoryIcon } from '@/components/nav-icons';
import {
  MENU_LINK_ACTIVE_CLASS,
  MENU_LINK_CLASS,
  SidebarUser,
  SignOutForms,
} from '@/components/shell';
import { serverApiClient } from '@/lib/api';
import { RedDot } from '@/components/ui';
import { currentPath, isActivePath } from '@/lib/current-path';
import { EMPLOYEE_ROLE_LABELS } from '@/lib/labels';
import { SECURITY_SETTINGS_PATH } from '@/lib/mfa-flow';
import { navigationFor } from '@/lib/navigation';

/**
 * The staff shell's menu: the search box, the links the role may reach, and
 * the way out. Rendered twice per screen — in the sidebar and in the phone
 * menu — and defined once, here.
 *
 * The links sit under the seven category headings (owner instruction,
 * 2026-09-27, evening), each heading carrying its category's lucide icon —
 * never an emoji (owner instruction, 2026-09-28, item 5). A heading is
 * itself a link, to where `categoryHref` sends it, and the item of the
 * screen being rendered is marked in sky (the proxy's `x-argaman-path`;
 * rendered from a template, so the mark moves with every navigation).
 *
 * Round 2c: each category is a `<details>`, closed as delivered at every
 * width, with the current screen's category alone carrying `open` — the
 * server knows the path, so no script is needed. Inside the summary the
 * heading text stays a link (press the name to go to the category's screen);
 * pressing anywhere else on the row, including the chevron, folds or unfolds
 * it. The `<details>` element is the browser's own disclosure, announced as
 * such to a screen reader, and the link inside it keeps its own role.
 */
export async function StaffNavLinks({ employee }: { employee: CurrentEmployee | null }) {
  // Offered only to a role the matrix lets search (F-03): a box that answers
  // every query with a refusal is worse than no box.
  const maySearch =
    employee !== null && employeePermissionScope(employee.role, 'global_search', 'read') !== 'none';

  const path = await currentPath();

  // The red dot (finding 8, 2026-10-01): an open emergency, re-read with
  // the page like everything else here. A refusal simply shows no dot.
  const hasOpenSos =
    employee === null
      ? false
      : await listSos(serverApiClient(), { open_only: true })
          .then((page) => page.items.length > 0)
          .catch(() => false);

  return (
    <>
      {maySearch && (
        <form action="/search" className="relative mb-5">
          <input
            name="q"
            type="search"
            placeholder="חיפוש"
            aria-label="חיפוש כללי"
            className="w-full rounded-md border-[1.5px] border-sand bg-white py-1.5 ps-3 pe-9 text-sm text-body placeholder:text-placeholder outline-none focus:border-blue focus:ring-3 focus:ring-sky"
          />
          <span className="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 text-placeholder">
            <Search aria-hidden="true" size={15} />
          </span>
        </form>
      )}

      {navigationFor(employee?.role).map((group) => {
        // "בית" is a button and "התראות" a main row of its own — neither is
        // a heading with children (fix run 2026-10-01, findings 5 and 9).
        if (group.key === 'home' || group.key === 'notifications') {
          const label = group.key === 'home' ? 'בית' : 'התראות';
          return (
            <Link
              key={group.key}
              href={group.href}
              aria-current={isActivePath(path, group.href) ? 'page' : undefined}
              className={`mb-2 flex items-center gap-2 ${
                isActivePath(path, group.href) ? MENU_LINK_ACTIVE_CLASS : MENU_LINK_CLASS
              }`}
            >
              <CategoryIcon category={group.key} />
              {label}
            </Link>
          );
        }
        // The category holding the screen being rendered — its own hub page
        // counts — arrives open; every other category arrives folded.
        const isActiveCategory =
          group.items.some((item) => isActivePath(path, item.href)) ||
          isActivePath(path, `/areas/${group.key}`);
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
                    aria-current={isActivePath(path, item.href) ? 'page' : undefined}
                    className={
                      isActivePath(path, item.href) ? MENU_LINK_ACTIVE_CLASS : MENU_LINK_CLASS
                    }
                  >
                    <span className="flex items-center gap-2">
                      {item.label}
                      {hasOpenSos && item.href === '/sos' ? <RedDot /> : null}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </details>
        );
      })}

      {/* The second factor's settings (Doc 2 §19.2), for the roles it applies to. */}
      {employee?.mfa?.applies === true && (
        <Link
          href={SECURITY_SETTINGS_PATH}
          className={
            isActivePath(path, SECURITY_SETTINGS_PATH) ? MENU_LINK_ACTIVE_CLASS : MENU_LINK_CLASS
          }
        >
          אבטחת החשבון
        </Link>
      )}

      {employee === null ? null : (
        <>
          <SidebarUser
            name={employee.full_name}
            role={EMPLOYEE_ROLE_LABELS[employee.role]}
            href="/profile"
          />
          <SignOutForms />
        </>
      )}
    </>
  );
}

/** "Name · role", or the fact that there is none. */
export function staffIdentity(employee: CurrentEmployee | null): string {
  return employee === null
    ? 'לא מזוהה'
    : `${employee.full_name} · ${EMPLOYEE_ROLE_LABELS[employee.role]}`;
}
