import Link from 'next/link';
import { redirect } from 'next/navigation';

import { asEmployee, currentActor } from '@/lib/actor';
import { EMPLOYEE_ROLE_LABELS } from '@/lib/labels';
import { navigationFor } from '@/lib/navigation';
import { signOut, signOutEverywhere } from '@/lib/session-actions';

export const dynamic = 'force-dynamic';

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

        {navigationFor(role).map((group) => {
          return (
            <div key={group.title} className="mb-4">
              <div className="mb-1 px-3 text-xs font-medium text-neutral-500 dark:text-neutral-400">
                {group.title}
              </div>
              <ul className="space-y-0.5">
                {group.items.map((item) => (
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
