import { redirect } from 'next/navigation';

import { asEmployee, currentActor } from '@/lib/actor';
import { currentPath } from '@/lib/current-path';
import { mfaDetourFor } from '@/lib/mfa-flow';
import { isAppOnlyRole } from '@/lib/navigation';

export const dynamic = 'force-dynamic';

/**
 * The staff shell's gate. The frame itself — sidebar, top bar and the phone
 * menu — lives in `template.tsx` beside this file, so that it remounts on
 * every navigation: that is what closes the phone menu and moves the menu's
 * active mark. See `components/shell.tsx`.
 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const actor = await currentActor();
  const employee = asEmployee(actor);

  // A customer identity has its own portal (DECISIONS.md section 19).
  // Sending them there beats a wall of refusals from the API, which would be
  // correct but unreadable.
  if (actor !== null && employee === null) redirect('/portal');

  /*
   * The hard lock of §19: an employee whose whole web navigation is
   * `/in-the-app` — the technician — is sent there from every other staff
   * address, typed or followed. Until now only the menu and the API's
   * refusals held this; the address bar did not. The path is the proxy's
   * `x-argaman-path`; when the header is missing there is nothing to compare,
   * and the soft protections still stand. The portal's own gate bounces an
   * employee to `/dashboard`, which lands here and ends at `/in-the-app` —
   * one hop each, so the loop terminates.
   */
  const path = await currentPath();
  if (
    employee !== null &&
    isAppOnlyRole(employee.role) &&
    path !== '' &&
    path !== '/in-the-app' &&
    !path.startsWith('/in-the-app/')
  ) {
    redirect('/in-the-app');
  }

  // The second factor (Doc 2 §19.2): a management session the API is holding
  // at the code, or at enrolment, is sent there rather than shown a shell of
  // screens that would each be refused with MFA_REQUIRED.
  const detour = mfaDetourFor(employee?.mfa?.step);
  if (detour !== null) redirect(detour);

  // An account still holding a management-issued initial password
  // (DECISIONS.md §8): nothing opens before a new password is chosen. Every
  // staff screen renders under this layout, so no (app) URL escapes the
  // detour; the set-password page clears the flag through
  // PATCH /me/preferences and only then does this gate open.
  if (employee?.must_change_password === true) redirect('/auth/set-password?flow=initial');

  return <>{children}</>;
}
