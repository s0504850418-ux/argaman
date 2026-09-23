import { redirect } from 'next/navigation';

import { asCustomer, isAccountOwner } from '@argaman/client-core';

import { PortalNavLinks, portalIdentity } from '@/components/portal-nav';
import { Shell, ShellIdentity } from '@/components/shell';
import { asEmployee, currentActor } from '@/lib/actor';

export const dynamic = 'force-dynamic';

/**
 * The customer portal's shell.
 *
 * DECISIONS.md section 19: one web application, and the shell chooses by the
 * resolved actor. An employee who lands here is sent to the staff screens; a
 * customer sees the portal. The links themselves, and the rule for which of
 * them a site employee is shown, are in `components/portal-nav.tsx`.
 *
 * The sidebar from `md` up is here; the phone menu is in `template.tsx`
 * beside this file, so that it closes on navigation — see
 * `components/shell.tsx` for why the two are split.
 */
export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const actor = await currentActor();

  // Staff have their own screens. Sending them there beats a portal full of
  // refusals for a customer scope they do not have.
  if (asEmployee(actor) !== null) redirect('/dashboard');

  const customer = asCustomer(actor);
  const owner = isAccountOwner(actor);

  return (
    <Shell
      sidebar={
        <>
          <ShellIdentity who={portalIdentity(customer)} detail={customer?.customer_name} />
          <PortalNavLinks customer={customer} owner={owner} />
        </>
      }
    >
      {customer === null ? <UnresolvedNotice /> : children}
    </Shell>
  );
}

/**
 * A session the API did not recognise.
 *
 * The proxy has already established that somebody is signed in; what is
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
