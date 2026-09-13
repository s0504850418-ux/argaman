import Link from 'next/link';
import { redirect } from 'next/navigation';

import type { EmployeeRole } from '@argaman/shared-types';

import { asEmployee, currentActor } from '@/lib/actor';
import { EMPLOYEE_ROLE_LABELS } from '@/lib/labels';
import { signOut, signOutEverywhere } from '@/lib/session-actions';

export const dynamic = 'force-dynamic';

const ALL_STAFF: readonly EmployeeRole[] = [
  'owner_admin',
  'senior_technician',
  'office_staff',
  'technician',
];
const OFFICE: readonly EmployeeRole[] = ['owner_admin', 'office_staff'];
const OFFICE_AND_SENIOR: readonly EmployeeRole[] = [
  'owner_admin',
  'senior_technician',
  'office_staff',
];
const MANAGEMENT: readonly EmployeeRole[] = ['owner_admin'];

interface NavItem {
  href: string;
  label: string;
  /** The roles the matrix lets through to the screen behind this link. */
  roles: readonly EmployeeRole[];
}

interface NavGroup {
  title: string;
  items: readonly NavItem[];
}

/**
 * The shell's navigation, filtered by what the signed-in role may reach.
 *
 * The role lists mirror `PERMISSION_MATRIX.md` and exist to keep the interface
 * honest rather than to enforce anything: a link nobody may follow is a link
 * that produces a refusal, and a screen full of those teaches the office to
 * ignore refusals. The API and RLS still decide, twice, whatever is on screen.
 */
const NAV_GROUPS: readonly NavGroup[] = [
  {
    title: 'עבודה',
    items: [
      { href: '/dashboard', label: 'לוח בקרה', roles: OFFICE_AND_SENIOR },
      { href: '/scheduling', label: 'לוח ביקורים', roles: OFFICE_AND_SENIOR },
      { href: '/tickets', label: 'קריאות', roles: ALL_STAFF },
      { href: '/sos', label: 'קריאות חירום', roles: ALL_STAFF },
      { href: '/approvals', label: 'אישורי חריגה', roles: OFFICE_AND_SENIOR },
      { href: '/quotes', label: 'הצעות מחיר', roles: OFFICE },
    ],
  },
  {
    title: 'לקוחות',
    items: [
      { href: '/crm', label: 'לידים', roles: OFFICE },
      { href: '/crm/import', label: 'ייבוא לידים', roles: MANAGEMENT },
      { href: '/customers', label: 'לקוחות ואתרים', roles: OFFICE_AND_SENIOR },
      { href: '/customer-users', label: 'משתמשי לקוח', roles: OFFICE },
    ],
  },
  {
    title: 'כספים',
    items: [
      { href: '/finance', label: 'חיובים ותשלומים', roles: MANAGEMENT },
      { href: '/expenses', label: 'הוצאות', roles: MANAGEMENT },
    ],
  },
  {
    title: 'מערכת',
    items: [
      { href: '/notifications', label: 'התראות', roles: ALL_STAFF },
      { href: '/checklists', label: 'רשימות בדיקה', roles: ALL_STAFF },
      { href: '/employees', label: 'צוות', roles: OFFICE_AND_SENIOR },
      { href: '/audit', label: 'יומן פעולות', roles: MANAGEMENT },
    ],
  },
];

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const actor = await currentActor();
  const employee = asEmployee(actor);

  // A customer identity has its own portal (DECISIONS.md section 19).
  // Sending them there beats a wall of refusals from the API, which would be
  // correct but unreadable.
  if (actor !== null && employee === null) redirect('/portal');

  const role = employee?.role;

  return (
    <div className="flex min-h-screen">
      <nav className="w-60 shrink-0 border-e border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
        <div className="mb-1 text-lg font-semibold tracking-tight">ארגמן</div>
        <div className="mb-5 text-xs text-neutral-500 dark:text-neutral-400">
          {employee === null
            ? 'לא מזוהה'
            : `${employee.full_name} · ${EMPLOYEE_ROLE_LABELS[employee.role]}`}
        </div>

        <form action="/search" className="mb-5">
          <input
            name="q"
            type="search"
            placeholder="חיפוש"
            aria-label="חיפוש כללי"
            className="w-full rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-800"
          />
        </form>

        {NAV_GROUPS.map((group) => {
          const visible = group.items.filter(
            (item) => role !== undefined && item.roles.includes(role),
          );
          if (visible.length === 0) return null;

          return (
            <div key={group.title} className="mb-4">
              <div className="mb-1 px-3 text-xs font-medium text-neutral-500 dark:text-neutral-400">
                {group.title}
              </div>
              <ul className="space-y-0.5">
                {visible.map((item) => (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      className="block rounded-md px-3 py-1.5 text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800"
                    >
                      {item.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}

        {employee === null ? null : (
          <div className="mt-6 border-t border-neutral-200 pt-4 dark:border-neutral-800">
            <form action={signOut}>
              <button
                type="submit"
                className="w-full rounded-md px-3 py-1.5 text-start text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800"
              >
                יציאה
              </button>
            </form>
            <form action={signOutEverywhere}>
              <button
                type="submit"
                className="w-full rounded-md px-3 py-1.5 text-start text-xs text-neutral-500 hover:bg-neutral-100 dark:text-neutral-400 dark:hover:bg-neutral-800"
              >
                יציאה מכל המכשירים
              </button>
            </form>
          </div>
        )}
      </nav>

      <main className="flex-1 p-8">{children}</main>
    </div>
  );
}
