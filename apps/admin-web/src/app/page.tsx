import { redirect } from 'next/navigation';

import { currentActor } from '@/lib/actor';

export const dynamic = 'force-dynamic';

/**
 * One application, two front doors.
 *
 * The shell chooses by the resolved actor, never by hostname (DECISIONS.md
 * section 19): a customer lands in the portal; staff land on the dashboard,
 * the office's first screen, and a role that cannot read it is redirected on
 * by the staff shell.
 */
export default async function RootPage() {
  const actor = await currentActor();
  redirect(actor?.actor_type === 'customer_user' ? '/portal' : '/dashboard');
}
