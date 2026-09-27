import Link from 'next/link';

import type { CurrentEmployee } from '@argaman/api-client';
import { employeePermissionScope } from '@argaman/shared-types';

import { MENU_LINK_CLASS, SignOutForms } from '@/components/shell';
import { EMPLOYEE_ROLE_LABELS } from '@/lib/labels';
import { SECURITY_SETTINGS_PATH } from '@/lib/mfa-flow';
import { navigationFor } from '@/lib/navigation';

/**
 * The staff shell's menu: the search box, the links the role may reach, and
 * the way out. Rendered twice per screen — in the sidebar and in the phone
 * menu — and defined once, here.
 *
 * The links sit under the seven category headings (owner instruction,
 * 2026-09-27, evening). A heading is itself a link, to where
 * `categoryHref` sends it, and its items are always listed under it — even
 * the one whose screen the heading opens — so nothing left the menu when the
 * headings became links.
 */
export function StaffNavLinks({ employee }: { employee: CurrentEmployee | null }) {
  // Offered only to a role the matrix lets search (F-03): a box that answers
  // every query with a refusal is worse than no box.
  const maySearch =
    employee !== null && employeePermissionScope(employee.role, 'global_search', 'read') !== 'none';

  return (
    <>
      {maySearch && (
        <form action="/search" className="mb-5">
          <input
            name="q"
            type="search"
            placeholder="חיפוש"
            aria-label="חיפוש כללי"
            className="w-full rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-800"
          />
        </form>
      )}

      {navigationFor(employee?.role).map((group) => (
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

      {/* The second factor's settings (Doc 2 §19.2), for the roles it applies to. */}
      {employee?.mfa?.applies === true && (
        <Link href={SECURITY_SETTINGS_PATH} className={MENU_LINK_CLASS}>
          אבטחת החשבון
        </Link>
      )}

      {employee === null ? null : <SignOutForms />}
    </>
  );
}

/** "Name · role", or the fact that there is none. */
export function staffIdentity(employee: CurrentEmployee | null): string {
  return employee === null
    ? 'לא מזוהה'
    : `${employee.full_name} · ${EMPLOYEE_ROLE_LABELS[employee.role]}`;
}
