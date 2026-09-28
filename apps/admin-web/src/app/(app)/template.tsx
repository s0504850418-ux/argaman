import { Bell } from 'lucide-react';

import { businessDate } from '@argaman/business-rules';

import { MobileMenu, Shell, ShellIdentity, TopBar } from '@/components/shell';
import { StaffNavLinks, staffIdentity } from '@/components/staff-nav';
import { IconLink } from '@/components/ui';
import { asEmployee, currentActor } from '@/lib/actor';
import { formatDateLong } from '@/lib/format';

export const dynamic = 'force-dynamic';

/**
 * The staff shell's frame, remounted on every navigation.
 *
 * A template rather than the layout on purpose: Next remounts a template and
 * keeps a layout, so the phone `<details>` menu is delivered closed each
 * time somebody arrives at a screen, and the sidebar's active mark is
 * computed for the screen actually being rendered. The actor is the same
 * `GET /me` the layout already made — `currentActor` is memoised for the
 * request.
 */
export default async function AppTemplate({ children }: { children: React.ReactNode }) {
  const employee = asEmployee(await currentActor());
  const firstName = employee?.full_name.split(' ')[0] ?? '';

  return (
    <Shell
      sidebar={
        <>
          <ShellIdentity who={staffIdentity(employee)} />
          <StaffNavLinks employee={employee} />
        </>
      }
      topbar={
        <TopBar>
          <div className="flex flex-col">
            <span className="font-heading text-lg font-extrabold text-ink">
              {firstName === '' ? 'שלום' : `שלום, ${firstName}`}
            </span>
            <span className="text-xs text-muted">{formatDateLong(businessDate(new Date()))}</span>
          </div>
          <div className="flex items-center gap-2.5">
            <IconLink href="/notifications" label="התראות">
              <Bell aria-hidden="true" size={17} />
            </IconLink>
          </div>
        </TopBar>
      }
    >
      <MobileMenu who={staffIdentity(employee)}>
        <StaffNavLinks employee={employee} />
      </MobileMenu>
      {children}
    </Shell>
  );
}
