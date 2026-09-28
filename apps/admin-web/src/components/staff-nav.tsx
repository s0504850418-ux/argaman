import Link from 'next/link';
import { Search } from 'lucide-react';

import type { CurrentEmployee } from '@argaman/api-client';
import { employeePermissionScope } from '@argaman/shared-types';

import { CategoryIcon } from '@/components/nav-icons';
import {
  MENU_LINK_ACTIVE_CLASS,
  MENU_LINK_CLASS,
  SidebarUser,
  SignOutForms,
} from '@/components/shell';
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
 */
export async function StaffNavLinks({ employee }: { employee: CurrentEmployee | null }) {
  // Offered only to a role the matrix lets search (F-03): a box that answers
  // every query with a refusal is worse than no box.
  const maySearch =
    employee !== null && employeePermissionScope(employee.role, 'global_search', 'read') !== 'none';

  const path = await currentPath();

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

      {navigationFor(employee?.role).map((group) => (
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
                  aria-current={isActivePath(path, item.href) ? 'page' : undefined}
                  className={
                    isActivePath(path, item.href) ? MENU_LINK_ACTIVE_CLASS : MENU_LINK_CLASS
                  }
                >
                  {item.label}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}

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
          <SidebarUser name={employee.full_name} role={EMPLOYEE_ROLE_LABELS[employee.role]} />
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
