import Link from 'next/link';

import type { CurrentCustomerUser } from '@argaman/api-client';

import { MENU_LINK_CLASS, SignOutForms } from '@/components/shell';
import { CUSTOMER_USER_ROLE_LABELS } from '@/lib/labels';

/**
 * The customer portal's menu.
 *
 * Nothing here decides what is allowed — the API refuses a request the matrix
 * forbids, and RLS refuses it again — so the list only hides what would be
 * refused. A site employee is not shown the money screens, because the one
 * thing the customer half of the matrix withholds from them is spend.
 *
 * Rendered twice per screen — in the sidebar and in the phone menu — and
 * defined once, here.
 */

interface NavItem {
  href: string;
  label: string;
  ownerOnly?: boolean;
}

const NAV_ITEMS: readonly NavItem[] = [
  { href: '/portal', label: 'ראשי' },
  { href: '/portal/tickets', label: 'הקריאות שלי' },
  { href: '/portal/visits', label: 'ביקורים' },
  { href: '/portal/sos', label: 'קריאות חירום' },
  { href: '/portal/notifications', label: 'הודעות' },
  { href: '/portal/approvals', label: 'אישורי תוספת זמן', ownerOnly: true },
  { href: '/portal/finance', label: 'חיובים ויתרה', ownerOnly: true },
  { href: '/portal/plan', label: 'המסלול שלי', ownerOnly: true },
  { href: '/portal/team', label: 'משתמשים והרשאות', ownerOnly: true },
];

export function PortalNavLinks({
  customer,
  owner,
}: {
  customer: CurrentCustomerUser | null;
  owner: boolean;
}) {
  const visible = NAV_ITEMS.filter((item) => item.ownerOnly !== true || owner);

  return (
    <>
      <ul className="space-y-0.5">
        {visible.map((item) => (
          <li key={item.href}>
            <Link href={item.href} className={MENU_LINK_CLASS}>
              {item.label}
            </Link>
          </li>
        ))}
      </ul>

      {customer === null ? null : <SignOutForms />}
    </>
  );
}

/** "Name · role", or the fact that there is none. */
export function portalIdentity(customer: CurrentCustomerUser | null): string {
  return customer === null
    ? 'לא מזוהה'
    : `${customer.full_name} · ${CUSTOMER_USER_ROLE_LABELS[customer.role]}`;
}
