import Link from 'next/link';

import type { CurrentEmployee } from '@argaman/api-client';
import { employeePermissionScope } from '@argaman/shared-types';

import { MENU_LINK_CLASS, SignOutForms } from '@/components/shell';
import { EMPLOYEE_ROLE_LABELS } from '@/lib/labels';
import { navigationFor } from '@/lib/navigation';

/**
 * The staff shell's menu: the search box, the links the role may reach, and
 * the way out. Rendered twice per screen — in the sidebar and in the phone
 * menu — and defined once, here.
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
        <div key={group.title} className="mb-4">
          <div className="mb-1 px-3 text-xs font-medium text-neutral-500 dark:text-neutral-400">
            {group.title}
          </div>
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
