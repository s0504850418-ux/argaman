import { redirect } from 'next/navigation';

import { Shell, ShellIdentity } from '@/components/shell';
import { StaffNavLinks, staffIdentity } from '@/components/staff-nav';
import { asEmployee, currentActor } from '@/lib/actor';
import { mfaDetourFor } from '@/lib/mfa-flow';

export const dynamic = 'force-dynamic';

/**
 * The staff shell: the sidebar from `md` up. The phone menu is in
 * `template.tsx` beside this file, so that it closes on navigation — see
 * `components/shell.tsx` for why the two are split.
 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const actor = await currentActor();
  const employee = asEmployee(actor);

  // A customer identity has its own portal (DECISIONS.md section 19).
  // Sending them there beats a wall of refusals from the API, which would be
  // correct but unreadable.
  if (actor !== null && employee === null) redirect('/portal');

  // The second factor (Doc 2 §19.2): a management session the API is holding
  // at the code, or at enrolment, is sent there rather than shown a shell of
  // screens that would each be refused with MFA_REQUIRED.
  const detour = mfaDetourFor(employee?.mfa?.step);
  if (detour !== null) redirect(detour);

  return (
    <Shell
      sidebar={
        <>
          <ShellIdentity who={staffIdentity(employee)} />
          <StaffNavLinks employee={employee} />
        </>
      }
    >
      {children}
    </Shell>
  );
}
