import { groupByCategory } from '@argaman/client-core';
import type { NavCategoryKey } from '@argaman/client-core';

/**
 * The customer portal's navigation.
 *
 * Nothing here decides what is allowed — the API refuses a request the matrix
 * forbids, and RLS refuses it again — so the list only hides what would be
 * refused. A site employee is not shown the money screens, because the one
 * thing the customer half of the matrix withholds from them is spend.
 *
 * Organised by the seven categories every menu shares (owner instruction,
 * 2026-09-27, evening; `NAV_CATEGORIES` in client-core). The items, their
 * names and which of them are the account owner's alone are what they were
 * when the menu was a flat list; a category holding nothing for the person
 * signed in is not shown. Kept out of the menu component so it can be tested.
 */

export interface PortalNavItem {
  href: string;
  label: string;
  /** The category the item is listed under. */
  category: NavCategoryKey;
  /** One sentence on the category's hub screen: what this screen is for. */
  description: string;
  /** Shown to the account owner only; a site employee would be refused. */
  ownerOnly?: boolean;
}

export interface PortalNavGroup {
  key: NavCategoryKey;
  /** The category's menu heading, with its mark. */
  title: string;
  /** Where the heading leads — see `portalCategoryHref`. */
  href: string;
  items: readonly PortalNavItem[];
}

/** Every screen the portal menu can offer, in category order. */
export const PORTAL_NAV_ITEMS: readonly PortalNavItem[] = [
  // 🏠 הבית
  {
    href: '/portal',
    label: 'ראשי',
    category: 'home',
    description: 'מה מתוכנן, מה פתוח ומה ממתין לכם.',
  },

  // 🔧 עבודה
  {
    href: '/portal/tickets',
    label: 'התקלות שלי',
    category: 'work',
    description: 'כל התקלות בסניפים שלכם, מהחדשה לישנה.',
  },
  {
    href: '/portal/visits',
    label: 'ביקורים',
    category: 'work',
    description: 'הביקורים בסניפים שלכם, מחודש אחורה ועד שלושה חודשים קדימה.',
  },
  {
    href: '/portal/sos',
    label: 'קריאות חירום',
    category: 'work',
    description: 'קריאת חירום לתקלה שאינה יכולה להמתין לביקור הבא.',
  },
  {
    href: '/portal/approvals',
    label: 'אישורי תוספת זמן',
    category: 'work',
    description: 'תוספות זמן שממתינות להחלטתכם.',
    ownerOnly: true,
  },

  // 💰 כספים
  {
    href: '/portal/finance',
    label: 'חיובים ויתרה',
    category: 'finance',
    description: 'החיובים והיתרה של הסניפים שלכם.',
    ownerOnly: true,
  },
  {
    href: '/portal/plan',
    label: 'המסלול שלי',
    category: 'finance',
    description: 'המסלול של כל סניף, ומה הוא כולל.',
    ownerOnly: true,
  },

  // 👷 צוות
  {
    href: '/portal/team',
    label: 'משתמשים והרשאות',
    category: 'team',
    description: 'המשתמשים מטעמכם, ולאילו סניפים יש להם גישה.',
    ownerOnly: true,
  },

  // 🔔 התראות — a standalone main item (fix run 2026-10-01, finding 5).
  {
    href: '/portal/notifications',
    label: 'התראות',
    category: 'notifications',
    description: 'ההתראות שנשלחו אליכם במערכת.',
  },
];

/**
 * Where a category heading leads: "הבית" to the portal's home, every other
 * category to its hub (owner instruction, 2026-09-27, evening).
 */
export function portalCategoryHref(key: NavCategoryKey): string {
  if (key === 'home') return '/portal';
  if (key === 'notifications') return '/portal/notifications';
  return `/portal/areas/${key}`;
}

/**
 * The groups the person signed in sees, in the categories' order: everything
 * for the account owner, and without the owner-only screens for anybody else.
 */
export function portalNavigationFor(owner: boolean): PortalNavGroup[] {
  const visible = PORTAL_NAV_ITEMS.filter((item) => item.ownerOnly !== true || owner);
  return groupByCategory(visible).map((section) => ({
    key: section.category.key,
    title: section.category.label,
    href: portalCategoryHref(section.category.key),
    items: section.items,
  }));
}
