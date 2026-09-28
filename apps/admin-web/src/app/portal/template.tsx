import { Bell } from 'lucide-react';

import { asCustomer, isAccountOwner } from '@argaman/client-core';

import { PortalNavLinks, portalIdentity } from '@/components/portal-nav';
import { MobileMenu, Shell, ShellIdentity, TopBar } from '@/components/shell';
import { IconLink } from '@/components/ui';
import { currentActor } from '@/lib/actor';

export const dynamic = 'force-dynamic';

/**
 * The portal's frame, remounted on every navigation.
 *
 * A template rather than the layout on purpose: Next remounts a template and
 * keeps a layout, so the phone `<details>` menu is delivered closed each
 * time somebody arrives at a screen and the sidebar's active mark follows
 * the navigation. The actor is the same `GET /me` the layout already made —
 * `currentActor` is memoised for the request.
 */
export default async function PortalTemplate({ children }: { children: React.ReactNode }) {
  const actor = await currentActor();
  const customer = asCustomer(actor);
  const firstName = customer?.full_name.split(' ')[0] ?? '';

  return (
    <Shell
      sidebar={
        <>
          <ShellIdentity who={portalIdentity(customer)} detail={customer?.customer_name} />
          <PortalNavLinks customer={customer} owner={isAccountOwner(actor)} />
        </>
      }
      topbar={
        <TopBar>
          <div className="flex flex-col">
            <span className="font-heading text-lg font-extrabold text-ink">
              {firstName === '' ? 'שלום' : `שלום, ${firstName}`}
            </span>
            <span className="text-xs text-muted">{customer?.customer_name}</span>
          </div>
          <IconLink href="/portal/notifications" label="הודעות">
            <Bell aria-hidden="true" size={17} />
          </IconLink>
        </TopBar>
      }
    >
      <MobileMenu who={portalIdentity(customer)}>
        <PortalNavLinks customer={customer} owner={isAccountOwner(actor)} />
      </MobileMenu>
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
    <section className="rounded-lg border border-gold bg-tint p-4 text-sm">
      <p className="font-heading font-bold text-warn-text">החשבון לא זוהה.</p>
      <p className="mt-1 text-warn-text/90">
        לא נמצא משתמש לקוח פעיל עבור הכניסה הזו. פנו למשרד ארגמן.
      </p>
    </section>
  );
}
