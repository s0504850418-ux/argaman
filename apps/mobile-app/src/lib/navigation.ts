import { groupByCategory, isNavCategoryKey } from '@argaman/client-core';
import type { CategorisedItem, NavCategoryKey, NavSection } from '@argaman/client-core';
import type { EmployeeRole } from '@argaman/shared-types';

/**
 * The phone's menus, under the seven categories (owner instruction,
 * 2026-09-27, evening).
 *
 * On the phone the menu of a surface is the block of buttons on its home
 * screen. This is that block as data, so the home screens, the category hubs
 * (`app/<surface>/areas/[category].tsx`) and tests/unit/mobile-navigation.test.ts
 * read one list. The grouping moved buttons under headings and did nothing
 * else: every item is one a role was offered before, to exactly the roles it
 * was offered to, with the label and the tone it had — apart from three of
 * the owner's labels, renamed as the owner wrote them ("רשימת לקוחות",
 * "חיובים ותשלומים", "עובדי ארגמן"). The office, a technician and a customer
 * have the buttons they had and nothing more.
 *
 * No React and no React Native here, so a Node test imports the file as it is.
 */

export type MenuSurface = 'staff' | 'field' | 'portal';

/** A button's tone, as `Button` in @argaman/mobile-core takes it. */
export type MenuTone = 'primary' | 'secondary' | 'danger';

/** One button: where it goes and what it says. */
export interface MenuLink {
  /** A route under apps/mobile-app/app. */
  href: string;
  label: string;
  /** The tone the button had before it was grouped; the menus' usual one is `secondary`. */
  tone?: MenuTone;
}

export interface MenuItem extends MenuLink, CategorisedItem {}

export interface OfficeMenuItem extends MenuItem {
  /** Offered to the office_staff role alone, as the office's home did before. */
  officeStaffOnly?: boolean;
}

export interface PortalMenuItem extends MenuItem {
  /**
   * Offered to the account owner alone — the portal home's `mayApprove`,
   * which is `isAccountOwner` from @argaman/client-core.
   */
  accountOwnerOnly?: boolean;
}

/**
 * The owner's "כל האזורים", grouped. Search is not in a category: it stays a
 * button of its own above them, as the search box sits above the web's menu.
 *
 * The inbox is here as "התראות", its name in the web's menu, because the
 * web's "מערכת" holds it; the button at the top of the owner's home is the
 * owner's home's own and is not part of this block.
 */
export const OWNER_MENU: readonly MenuItem[] = [
  { category: 'customers', href: '/staff/customers', label: 'רשימת לקוחות' },
  { category: 'sales', href: '/staff/crm', label: 'לידים' },
  { category: 'sales', href: '/staff/quotes', label: 'הצעות מחיר' },
  { category: 'sales', href: '/staff/crm/import', label: 'ייבוא לידים' },
  { category: 'work', href: '/staff/visits', label: 'לוח ביקורים' },
  { category: 'work', href: '/staff/tickets', label: 'קריאות' },
  { category: 'work', href: '/staff/sos', label: 'קריאות חירום' },
  { category: 'work', href: '/staff/approvals', label: 'אישורי זמן נוסף' },
  { category: 'work', href: '/staff/checklists', label: 'בדיקות תחזוקה' },
  { category: 'finance', href: '/staff/finance', label: 'חיובים ותשלומים' },
  { category: 'finance', href: '/staff/expenses', label: 'הוצאות' },
  { category: 'finance', href: '/staff/expenses/imports', label: 'ייבוא הוצאות' },
  { category: 'finance', href: '/staff/plan-templates', label: 'מחירון מסלולים' },
  { category: 'finance', href: '/staff/maintenance-catalog', label: 'מחירון אחזקה' },
  { category: 'team', href: '/staff/team', label: 'הצוות' },
  { category: 'team', href: '/staff/employees', label: 'עובדי ארגמן' },
  { category: 'team', href: '/staff/customer-users', label: 'משתמשי לקוח' },
  { category: 'system', href: '/staff/notifications', label: 'התראות' },
  { category: 'system', href: '/staff/audit', label: 'יומן פעולות' },
  { category: 'system', href: '/staff/reconciliation', label: 'עבודה שלא נשלחה' },
];

/** The owner's search: a button above the categories, in none of them. */
export const OWNER_SEARCH: MenuLink = { href: '/staff/search', label: 'חיפוש' };

/**
 * The office's home: the inbox for everyone who reaches it, and expenses for
 * the office role (DECISIONS.md §41, 2026-09-27). The inbox button keeps the
 * primary tone it had; its label carries the unread count on the home screen.
 */
export const OFFICE_MENU: readonly OfficeMenuItem[] = [
  { category: 'finance', href: '/staff/expenses', label: 'הוצאות', officeStaffOnly: true },
  // The team directory (owner instruction, 2026-09-28, item 12ב): every
  // staff role, the office included, may ring a colleague from the list.
  { category: 'team', href: '/staff/team', label: 'הצוות' },
  { category: 'system', href: '/staff/notifications', label: 'הודעות', tone: 'primary' },
];

/** The day screen's buttons. Maestro's technician-offline flow taps "עבודה שממתינה לשליחה" by that label. */
export const FIELD_MENU: readonly MenuItem[] = [
  { category: 'work', href: '/field/sos', label: 'קריאות חירום', tone: 'danger' },
  { category: 'finance', href: '/field/catalog', label: 'מה נכלל — מחירון אחזקה' },
  // The team directory (owner instruction, 2026-09-28, item 12ב), cached so
  // a technician can ring a colleague with no signal.
  { category: 'team', href: '/field/team', label: 'הצוות' },
  { category: 'system', href: '/field/sync', label: 'עבודה שממתינה לשליחה' },
];

/**
 * The portal home's "עוד באזור האישי". The rest of that home — opening a
 * ticket or an emergency, the visits, the tickets, the approvals card — is
 * the home's own content and not a menu.
 */
export const PORTAL_MENU: readonly PortalMenuItem[] = [
  { category: 'work', href: '/portal/sos', label: 'קריאות חירום' },
  {
    category: 'work',
    href: '/portal/approvals',
    label: 'אישורי תוספת זמן',
    accountOwnerOnly: true,
  },
  { category: 'finance', href: '/portal/finance', label: 'חיובים ויתרה', accountOwnerOnly: true },
  { category: 'finance', href: '/portal/plan', label: 'המסלול שלי', accountOwnerOnly: true },
  { category: 'team', href: '/portal/team', label: 'משתמשים והרשאות', accountOwnerOnly: true },
  { category: 'system', href: '/portal/notifications', label: 'הודעות' },
];

/**
 * The staff surface's menu for a role: the owner's for owner_admin, the
 * office's for anyone else who reaches the staff home — which is the same
 * split the home screen makes.
 */
export function staffMenuFor(role: EmployeeRole | null): NavSection<MenuItem>[] {
  if (role === 'owner_admin') return groupByCategory(OWNER_MENU);
  return groupByCategory(
    OFFICE_MENU.filter((item) => item.officeStaffOnly !== true || role === 'office_staff'),
  );
}

/** The field surface's menu: the same for a technician and a senior technician, as before. */
export function fieldMenu(): NavSection<MenuItem>[] {
  return groupByCategory(FIELD_MENU);
}

/** The portal's menu: a site employee keeps the two items every customer user had. */
export function portalMenuFor(isAccountOwner: boolean): NavSection<MenuItem>[] {
  return groupByCategory(
    PORTAL_MENU.filter((item) => item.accountOwnerOnly !== true || isAccountOwner),
  );
}

/** The surface's home screen. */
export function surfaceHome(surface: MenuSurface): string {
  return `/${surface}`;
}

/**
 * Where a category's heading leads: its hub, `/<surface>/areas/<key>`. As on
 * the web, two categories are a screen already: home is the home screen,
 * which no home screen repeats as a heading, and customers is the customer
 * list — the category the owner defined as "the customer list, each customer
 * opening with its sites" (2026-09-27, evening). Only the staff surface has it.
 */
export function categoryHref(surface: MenuSurface, key: NavCategoryKey): string {
  if (key === 'home') return surfaceHome(surface);
  if (key === 'customers' && surface === 'staff') return '/staff/customers';
  return `/${surface}/areas/${key}`;
}

/**
 * The one section a hub shows, from the menu the role already has; null for
 * a key that is not a category, or a category with nothing in it for the role.
 */
export function menuSection(
  sections: readonly NavSection<MenuItem>[],
  key: string | undefined,
): NavSection<MenuItem> | null {
  if (key === undefined || !isNavCategoryKey(key)) return null;
  return sections.find((section) => section.category.key === key) ?? null;
}

/** The inbox button's label: its name, and the unread count when there is one. */
export function inboxLabel(unread: number): string {
  return unread > 0 ? `הודעות (${String(unread)})` : 'הודעות';
}
