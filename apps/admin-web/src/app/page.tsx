import { redirect } from 'next/navigation';

import { currentActor } from '@/lib/actor';
import { landingPathFor } from '@/lib/navigation';

export const dynamic = 'force-dynamic';

/**
 * One application, two front doors.
 *
 * The shell chooses by the resolved actor, never by hostname (DECISIONS.md
 * section 19): a customer lands in the portal; an employee lands on the first
 * screen their role is offered — the dashboard for the office, the ticket
 * list for a technician. The rule itself lives beside the navigation it is
 * derived from, in `landingPathFor`.
 */
export default async function RootPage() {
  const actor = await currentActor();
  redirect(landingPathFor(actor));
}
