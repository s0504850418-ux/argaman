import Link from 'next/link';
import { redirect } from 'next/navigation';

import { asCustomer, isAccountOwner } from '@argaman/client-core';

import { asEmployee, currentActor } from '@/lib/actor';
import { CUSTOMER_USER_ROLE_LABELS } from '@/lib/labels';
import { signOut, signOutEverywhere } from '@/lib/session-actions';

export const dynamic = 'force-dynamic';

/**
 * The customer portal's shell.
 *
 * DECISIONS.md section 19: one web application, and the shell chooses by the
 * resolved actor. An employee who lands here is sent to the staff screens; a
 * customer sees the portal. Nothing here decides what is allowed — the API
 * refuses a request the matrix forbids, and RLS refuses it again — so the
 * navigation only hides what would be refused. A site employee is not shown
 * the money screens, because the one thing the customer half of the matrix
 * withholds from them is spend.
 */

interface NavItem {
  href: string;
  label: string;
  ownerOnly?: boolean;
}

const NAV_ITEMS: readonly NavItem[] = [
  { href: '/portal', label: 'ראשי' },
  { href: '/portal/tickets', label: 'הקריאות שלי' },
  { href: '/portal/visits', label: 'ביקורים' },
  { href: '/portal/sos', label: 'קריאות חירום' },
  { href: '/portal/notifications', label: 'הודעות' },
  { href: '/portal/approvals', label: 'אישורי תוספת זמן', ownerOnly: true },
  { href: '/portal/finance', label: 'חיובים ויתרה', ownerOnly: true },
  { href: '/portal/plan', label: 'המסלול שלי', ownerOnly: true },
  { href: '/portal/team', label: 'משתמשים והרשאות', ownerOnly: true },
];

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const actor = await currentActor();

  // Staff have their own screens. Sending them there beats a portal full of
  // refusals for a customer scope they do not have.
  if (asEmployee(actor) !== null) redirect('/dashboard');

  const customer = asCustomer(actor);
  const owner = isAccountOwner(actor);
  const visible = NAV_ITEMS.filter((item) => item.ownerOnly !== true || owner);

  return (
    <div className="flex min-h-screen">
      <nav className="w-60 shrink-0 border-e border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
        <div className="mb-1 text-lg font-semibold tracking-tight">ארגמן</div>
        <div className="mb-5 text-xs text-neutral-500 dark:text-neutral-400">
          {customer === null
            ? 'לא מזוהה'
            : `${customer.full_name} · ${CUSTOMER_USER_ROLE_LABELS[customer.role]}`}
        </div>
        {customer?.customer_name == null ? null : (
          <div className="mb-5 text-sm">{customer.customer_name}</div>
        )}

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

        {customer === null ? null : (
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

      <main className="flex-1 p-8">{customer === null ? <UnresolvedNotice /> : children}</main>
    </div>
  );
}

/**
 * A session the API did not recognise.
 *
 * The middleware has already established that somebody is signed in; what is
 * missing is the record behind the token — a customer user disabled since the
 * cookie was set, or an identity nobody attached to a customer. Saying so is
 * better than a portal of empty lists.
 */
function UnresolvedNotice() {
  return (
    <section className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm dark:border-amber-900 dark:bg-amber-950">
      <p className="font-medium text-amber-900 dark:text-amber-200">החשבון לא זוהה.</p>
      <p className="mt-1 text-amber-800 dark:text-amber-300">
        לא נמצא משתמש לקוח פעיל עבור הכניסה הזו. פנו למשרד ארגמן.
      </p>
    </section>
  );
}
