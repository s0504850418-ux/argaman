import { asCustomer, isAccountOwner } from '@argaman/client-core';

import { PortalNavLinks, portalIdentity } from '@/components/portal-nav';
import { MobileMenu } from '@/components/shell';
import { currentActor } from '@/lib/actor';

export const dynamic = 'force-dynamic';

/**
 * The portal's phone menu, above every screen below `md`.
 *
 * A template rather than part of the layout on purpose: Next remounts a
 * template on every navigation and keeps a layout, so a `<details>` here is
 * delivered closed each time somebody arrives at a screen, and one in the
 * layout would stay open after they chose it. The actor is the same `GET /me`
 * the layout already made — `currentActor` is memoised for the request.
 */
export default async function PortalTemplate({ children }: { children: React.ReactNode }) {
  const actor = await currentActor();
  const customer = asCustomer(actor);

  return (
    <>
      <MobileMenu who={portalIdentity(customer)}>
        <PortalNavLinks customer={customer} owner={isAccountOwner(actor)} />
      </MobileMenu>
      {children}
    </>
  );
}
