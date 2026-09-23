import { MobileMenu } from '@/components/shell';
import { StaffNavLinks, staffIdentity } from '@/components/staff-nav';
import { asEmployee, currentActor } from '@/lib/actor';

export const dynamic = 'force-dynamic';

/**
 * The staff shell's phone menu, above every screen below `md`.
 *
 * A template rather than part of the layout on purpose: Next remounts a
 * template on every navigation and keeps a layout, so a `<details>` here is
 * delivered closed each time somebody arrives at a screen, and one in the
 * layout would stay open after they chose it. The actor is the same `GET /me`
 * the layout already made — `currentActor` is memoised for the request.
 */
export default async function AppTemplate({ children }: { children: React.ReactNode }) {
  const employee = asEmployee(await currentActor());

  return (
    <>
      <MobileMenu who={staffIdentity(employee)}>
        <StaffNavLinks employee={employee} />
      </MobileMenu>
      {children}
    </>
  );
}
