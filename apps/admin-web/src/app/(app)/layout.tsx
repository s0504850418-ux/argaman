import Link from 'next/link';
import { redirect } from 'next/navigation';

import type { EmployeeRole } from '@argaman/shared-types';

import { asEmployee, currentActor } from '@/lib/actor';
import { EMPLOYEE_ROLE_LABELS } from '@/lib/labels';
import { createSupabaseServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/**
 * Leaving, on this computer.
 *
 * A server action, like signing in: the session is an httpOnly cookie set by
 * the server, so ending it is a server operation and the browser never holds
 * the token to discard. `redirect` throws, so it sits outside anything that
 * could catch it.
 */
async function signOut() {
  'use server';

  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut();
  redirect('/login');
}

/**
 * Leaving, everywhere.
 *
 * `PRE_IMPLEMENTATION_CHECKLIST.md` section 8 asks for "logout all devices via
 * Supabase's session invalidation API", and this is it: `scope: 'global'`
 * revokes every refresh token the account holds, so a session on a phone that
 * has been lost stops working on its next refresh rather than at its own
 * expiry.
 *
 * Offered beside the ordinary sign-out rather than instead of it, because they
 * answer different questions. One is "I am done at this desk"; the other is "I
 * do not know where my phone is".
 */
async function signOutEverywhere() {
  'use server';

  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut({ scope: 'global' });
  redirect('/login?signed_out=all');
}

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

      <main className="flex-1 p-8">
        {actor !== null && employee === null ? <CustomerNotice /> : children}
      </main>
    </div>
  );
}

/**
 * A customer identity that reached the Admin interface.
 *
 * Their own portal is a different application. Rendering the staff screens for
 * them would produce a wall of refusals from the API, which is correct but
 * unreadable; saying so plainly is better.
 */
function CustomerNotice() {
  return (
    <section className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm dark:border-amber-900 dark:bg-amber-950">
      <p className="font-medium text-amber-900 dark:text-amber-200">ממשק זה מיועד לצוות ארגמן.</p>
      <p className="mt-1 text-amber-800 dark:text-amber-300">
        החשבון שלכם הוא חשבון לקוח. השירותים ללקוחות זמינים באפליקציית הלקוח.
      </p>
    </section>
  );
}
