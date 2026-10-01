import { groupByCategory, isNavCategoryKey } from '@argaman/client-core';
import type { CategorisedItem, NavCategoryKey, NavSection } from '@argaman/client-core';
import type { EmployeeRole } from '@argaman/shared-types';

/**
 * The phone's menus, under the seven categories (owner instruction,
 * 2026-09-27, evening).
 *
 * On the phone the menu of a surface lives in the side drawer behind every
 * header, and each category's hub (`app/<surface>/areas/[category].tsx`)
 * shows its own slice. This is that menu as data, so the drawer, the hubs and
 * tests/unit/mobile-navigation.test.ts read one list. Every item is one a
 * role was offered before, to exactly the roles it was offered to, with the
 * label it had — apart from the labels the owner renamed. Round 2c adds a
 * one-line `description` per item, for the hubs' nav rows; it changes
 * nothing about who gets what.
 *
 * The unsent-work row appears ONCE per role, as a menu item under "מערכת" —
 * the drawer no longer pins a second, hard-coded copy at its foot (round 2c
 * item 14). The office_staff role has no such row at all: the staff
 * reconciliation queue is management's screen, and offering the office a row
 * its first tap refuses was a bug, not a capability.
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
  /** One short Hebrew line under the title on a hub's nav row (round 2c item 11). */
  description?: string;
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
 * The owner's "כל האזורים", grouped. Search is not in a category: it is the
 * search box at the top of the drawer, as the search box sits above the
 * web's menu.
 *
 * The inbox is here as "התראות", its name in the web's menu, because the
 * web's "מערכת" holds it; since the header's bell left (round 2c item 13)
 * this row also carries the unread count in the drawer.
 */
export const OWNER_MENU: readonly MenuItem[] = [
  {
    category: 'customers',
    href: '/staff/customers',
    label: 'רשימת לקוחות',
    description: 'כל לקוח נפתח עם הסניפים שלו',
  },
  // Beside the customer list (fix run 2026-10-01, finding 9): customer-side
  // people belong with the customers, not with Argaman's own team.
  {
    category: 'customers',
    href: '/staff/customer-users',
    label: 'משתמשי לקוח',
    description: 'מי מטעם הלקוחות משתמש במערכת',
  },
  {
    category: 'sales',
    href: '/staff/crm',
    label: 'לידים',
    description: 'עסקאות שמתבשלות, ממגע ראשון עד סגירה',
  },
  {
    category: 'sales',
    href: '/staff/quotes',
    label: 'הצעות מחיר',
    description: 'הצעות לחלקים וחומרים, והאישורים שלהן',
  },
  {
    category: 'sales',
    href: '/staff/crm/import',
    label: 'ייבוא לידים',
    description: 'קליטת לידים מקובץ ה־CRM הזמני',
  },
  {
    category: 'work',
    href: '/staff/visits',
    label: 'לוח ביקורים',
    description: 'הביקורים לפי יום, והשיבוצים שלהם',
  },
  {
    category: 'work',
    href: '/staff/tickets',
    label: 'תקלות',
    description: 'תקלות פתוחות וסגורות',
  },
  {
    category: 'work',
    href: '/staff/sos',
    label: 'קריאות חירום',
    description: 'קריאות חירום, מהפתיחה עד הסגירה',
  },
  {
    category: 'work',
    href: '/staff/approvals',
    label: 'אישורי זמן נוסף',
    description: 'בקשות טכנאים לזמן נוסף, לאישור או דחייה',
  },
  {
    category: 'work',
    href: '/staff/checklists',
    label: 'בדיקות תחזוקה',
    description: 'רשימות הבדיקה שהטכנאים מסמנים בביקור',
  },
  {
    category: 'finance',
    href: '/staff/finance',
    label: 'חיובים ותשלומים',
    description: 'החיובים, התשלומים והיתרות של הסניפים',
  },
  // The owner's own money screen (finding 19, 2026-10-01). This menu is the
  // owner's by construction (staffMenuFor), and the API and RLS refuse
  // everyone else anyway.
  {
    category: 'finance',
    href: '/staff/finance/salaries',
    label: 'משכורות',
    description: 'שכר חודשי גלובלי לעובד, רכב והטבות',
  },
  {
    category: 'finance',
    href: '/staff/expenses',
    label: 'הוצאות',
    description: 'רישום הוצאות וסקירתן',
  },
  {
    category: 'finance',
    href: '/staff/expenses/imports',
    label: 'ייבוא הוצאות',
    description: 'קליטת הוצאות מקובץ אקסל',
  },
  {
    category: 'finance',
    href: '/staff/plan-templates',
    label: 'מחירון מסלולים',
    description: 'חבילות המסלולים שמהן נבנה מסלול לסניף',
  },
  {
    category: 'finance',
    href: '/staff/maintenance-catalog',
    label: 'מחירון אחזקה',
    description: 'העבודות מהמחירון ומה כלול בכל אחת',
  },
  {
    category: 'team',
    href: '/staff/team',
    label: 'הצוות',
    description: 'רשימת הטלפונים של צוות ארגמן',
  },
  {
    category: 'team',
    href: '/staff/employees',
    label: 'עובדי ארגמן',
    description: 'פרטי עובד, איפוסי סיסמה והשבתה',
  },
  {
    category: 'notifications',
    href: '/staff/notifications',
    label: 'התראות',
    description: 'מה שהמערכת שלחה אליך',
  },
  {
    category: 'system',
    href: '/staff/audit',
    label: 'יומן פעולות',
    description: 'מי עשה מה ומתי, לקריאה בלבד',
  },
  {
    category: 'system',
    href: '/staff/reconciliation',
    label: 'עבודה שלא נשלחה',
    description: 'עבודה שנשארה בטלפון של טכנאי והועברה לטיפול',
  },
];

/** The owner's search: the drawer's search box submits to this screen. */
export const OWNER_SEARCH: MenuLink = { href: '/staff/search', label: 'חיפוש' };

/**
 * The office's home: the inbox for everyone who reaches it, and expenses for
 * the office role (DECISIONS.md §41, 2026-09-27). The inbox keeps the
 * primary tone it had; its drawer row carries the unread count.
 */
export const OFFICE_MENU: readonly OfficeMenuItem[] = [
  {
    category: 'finance',
    href: '/staff/expenses',
    label: 'הוצאות',
    officeStaffOnly: true,
    description: 'רישום הוצאה חדשה מהטלפון',
  },
  // The team directory (owner instruction, 2026-09-28, item 12ב): every
  // staff role, the office included, may ring a colleague from the list.
  {
    category: 'team',
    href: '/staff/team',
    label: 'הצוות',
    description: 'רשימת הטלפונים של צוות ארגמן',
  },
  {
    category: 'notifications',
    href: '/staff/notifications',
    label: 'התראות',
    tone: 'primary',
    description: 'מה שהמערכת שלחה אליך',
  },
];

/**
 * The technician's drawer. Maestro's technician-offline flow taps
 * "עבודה שממתינה לשליחה" by that label, which exists exactly once — here.
 * "התראות" joined when the header's bell left (round 2c item 13):
 * `/field/notifications` existed already; only the menu row was missing.
 */
export const FIELD_MENU: readonly MenuItem[] = [
  {
    category: 'work',
    href: '/field/sos',
    label: 'קריאות חירום',
    tone: 'danger',
    description: 'הקריאות הפתוחות עכשיו — דורש רשת',
  },
  {
    category: 'finance',
    href: '/field/catalog',
    label: 'מה נכלל — מחירון אחזקה',
    description: 'מה כלול בכל עבודה מהמחירון',
  },
  // The team directory (owner instruction, 2026-09-28, item 12ב), cached so
  // a technician can ring a colleague with no signal.
  {
    category: 'team',
    href: '/field/team',
    label: 'הצוות',
    description: 'רשימת הטלפונים של צוות ארגמן',
  },
  {
    category: 'notifications',
    href: '/field/notifications',
    label: 'התראות',
    description: 'מה שהמערכת שלחה אליך',
  },
  {
    category: 'system',
    href: '/field/sync',
    label: 'עבודה שממתינה לשליחה',
    description: 'מה שנשמר בטלפון וטרם הגיע לשרת',
  },
];

/**
 * The portal home's "עוד באזור האישי". The rest of that home — opening a
 * ticket or an emergency, the visits, the tickets, the approvals card — is
 * the home's own content and not a menu.
 */
export const PORTAL_MENU: readonly PortalMenuItem[] = [
  {
    category: 'work',
    href: '/portal/sos',
    label: 'קריאות חירום',
    description: 'קריאות החירום של הסניפים שלך',
  },
  {
    category: 'work',
    href: '/portal/approvals',
    label: 'אישורי תוספת זמן',
    accountOwnerOnly: true,
    description: 'בקשות לתוספת זמן שממתינות לאישורך',
  },
  {
    category: 'finance',
    href: '/portal/finance',
    label: 'חיובים ויתרה',
    accountOwnerOnly: true,
    description: 'החיובים והיתרה של הסניפים שלך',
  },
  {
    category: 'finance',
    href: '/portal/plan',
    label: 'המסלול שלי',
    accountOwnerOnly: true,
    description: 'המסלול של כל סניף ומה כלול בו',
  },
  {
    category: 'team',
    href: '/portal/team',
    label: 'משתמשים והרשאות',
    accountOwnerOnly: true,
    description: 'מי מהעסק שלך רואה אילו סניפים',
  },
  {
    category: 'notifications',
    href: '/portal/notifications',
    label: 'התראות',
    description: 'מה שהמערכת שלחה אליך',
  },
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

/** The portal's menu: a site employee keeps the items every customer user had. */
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

/** The surface's inbox route — the row the drawer wears the unread count on. */
export function inboxHref(surface: MenuSurface): string {
  return `/${surface}/notifications`;
}

/**
 * The category the drawer auto-opens: the one whose item the current screen
 * sits under, by the longest matching href prefix (round 2c item 14).
 */
export function activeCategory(
  sections: readonly NavSection<MenuItem>[],
  pathname: string,
): NavCategoryKey | null {
  const path = pathname.split('?')[0] ?? '';
  let best: { key: NavCategoryKey; length: number } | null = null;
  for (const section of sections) {
    for (const item of section.items) {
      const href = item.href.split('?')[0] ?? '';
      if (path === href || path.startsWith(`${href}/`)) {
        if (best === null || href.length > best.length) {
          best = { key: section.category.key, length: href.length };
        }
      }
    }
  }
  return best?.key ?? null;
}
