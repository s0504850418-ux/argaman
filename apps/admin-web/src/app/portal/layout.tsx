import { redirect } from 'next/navigation';

import { asEmployee, currentActor } from '@/lib/actor';

export const dynamic = 'force-dynamic';

/**
 * The customer portal's gate.
 *
 * DECISIONS.md section 19: one web application, and the shell chooses by the
 * resolved actor. An employee who lands here is sent to the staff screens; a
 * customer sees the portal. The frame itself lives in `template.tsx` beside
 * this file — remounted on every navigation, which closes the phone menu and
 * moves the menu's active mark. The links themselves, and the rule for which
 * of them a site employee is shown, are in `lib/portal-navigation.ts`.
 */
export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const actor = await currentActor();

  // Staff have their own screens. Sending them there beats a portal full of
  // refusals for a customer scope they do not have.
  if (asEmployee(actor) !== null) redirect('/dashboard');

  return <>{children}</>;
}
