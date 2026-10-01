import type { CurrentActor } from '@argaman/api-client';
import { groupByCategory } from '@argaman/client-core';
import type { NavCategoryKey } from '@argaman/client-core';
import type { EmployeeRole, PermissionResource } from '@argaman/shared-types';

/**
 * The staff shell's navigation, filtered by what the signed-in role may reach.
 *
 * The role lists mirror `PERMISSION_MATRIX.md` and exist to keep the interface
 * honest rather than to enforce anything: a link nobody may follow is a link
 * that produces a refusal, and a screen full of those teaches the office to
 * ignore refusals. The API and RLS still decide, twice, whatever is on screen.
 *
 * Organised by the seven categories every menu shares (owner instruction,
 * 2026-09-27, evening; `NAV_CATEGORIES` in client-core). A category only
 * organises: each item keeps exactly the roles and the resource it had when
 * the menu was four flat groups, a role is offered the same screens as
 * before, and a category with nothing in it for a role is not shown to it.
 * Each heading is a link — to the category's hub, which lists the same items
 * with a sentence each (`app/(app)/areas/[category]`), or see `categoryHref`.
 *
 * Kept out of the layout so it can be tested. An item whose screen is one
 * matrix resource names it, and a unit test refuses any role that resource
 * does not let read. That check would have caught the overage queue being
 * offered to a senior technician, whom the matrix gives no access to at all
 * (QA finding D5).
 */

/**
 * A technician works from the app only (DECISIONS.md §19, the owner's decision
 * of 2026-09-23). On the web they get one page that says so, and it is where
 * they land — never the office's screens (owner instruction, 2026-09-24).
 */
const TECHNICIAN: readonly EmployeeRole[] = ['technician'];
const OFFICE: readonly EmployeeRole[] = ['owner_admin', 'office_staff'];
const OFFICE_AND_SENIOR: readonly EmployeeRole[] = [
  'owner_admin',
  'senior_technician',
  'office_staff',
];
const MANAGEMENT: readonly EmployeeRole[] = ['owner_admin'];

export interface NavItem {
  href: string;
  label: string;
  /** The category the item is listed under. */
  category: NavCategoryKey;
  /** One sentence on the category's hub screen: what this screen is for. */
  description: string;
  /** The roles the matrix lets through to the screen behind this link. */
  roles: readonly EmployeeRole[];
  /**
   * The matrix resource this screen lists, where it is exactly one. When set,
   * every role in `roles` must have read access to it, and a test says so.
   */
  resource?: PermissionResource;
}

export interface NavGroup {
  key: NavCategoryKey;
  /** The category's menu heading, with its mark. */
  title: string;
  /** Where the heading leads — see `categoryHref`. */
  href: string;
  items: readonly NavItem[];
}

/** Every screen the staff menu can offer, in category order. */
export const NAV_ITEMS: readonly NavItem[] = [
  // 🏠 הבית
  {
    href: '/in-the-app',
    label: 'העבודה שלי — באפליקציה',
    category: 'home',
    description: 'הביקורים, התקלות ורשימות הבדיקה שלך נמצאים באפליקציה בטלפון.',
    roles: TECHNICIAN,
  },
  {
    href: '/dashboard',
    label: 'לוח בקרה',
    category: 'home',
    description: 'מה דורש טיפול עכשיו, ומצב העסק במבט אחד.',
    roles: OFFICE_AND_SENIOR,
  },

  // 👥 לקוחות — the customer list; a customer opens its card, with its sites.
  {
    href: '/customers',
    label: 'רשימת לקוחות',
    category: 'customers',
    description: 'כל הלקוחות; כל לקוח נפתח לכרטיס עם הסניפים שלו.',
    roles: OFFICE_AND_SENIOR,
  },
  // Beside the customer list (fix run 2026-10-01, finding 9): customer-side
  // people belong with the customers, not with Argaman's own team.
  {
    href: '/customer-users',
    label: 'משתמשי לקוח',
    category: 'customers',
    description: 'מי מטעם הלקוחות משתמש במערכת, ולאילו סניפים יש לו גישה.',
    roles: OFFICE,
  },

  // 📈 מכירות
  {
    href: '/crm',
    label: 'לידים',
    category: 'sales',
    description: 'הלידים שדורשים טיפול היום, לפי הסדר שבו כדאי לעבור עליהם.',
    roles: OFFICE,
  },
  {
    href: '/quotes',
    label: 'הצעות מחיר',
    category: 'sales',
    description: 'הצעות המחיר שנסגרות בטלפון או בוואטסאפ ונרשמות כאן.',
    roles: OFFICE,
  },
  {
    href: '/crm/import',
    label: 'ייבוא לידים',
    category: 'sales',
    description: 'ייבוא לידים מקובצי CSV, עם תצוגה מקדימה לפני שדבר נכתב.',
    roles: MANAGEMENT,
  },

  // 🔧 עבודה
  {
    href: '/scheduling',
    label: 'לוח ביקורים',
    category: 'work',
    description: 'הביקורים המתוכננים, יום אחר יום.',
    roles: OFFICE_AND_SENIOR,
  },
  {
    href: '/tickets',
    label: 'תקלות',
    category: 'work',
    description: 'כל התקלות במערכת, מהחדשה לישנה.',
    roles: OFFICE_AND_SENIOR,
  },
  {
    href: '/sos',
    label: 'קריאות חירום',
    category: 'work',
    description: 'קריאות החירום, ויעד ההגעה של כל אחת מהן.',
    roles: OFFICE_AND_SENIOR,
  },
  /*
   * The office and management only. `time_overages` is N for a senior
   * technician on every action — read, create and both approvals — so the
   * queue behind this link could only ever refuse them.
   */
  {
    href: '/approvals',
    label: 'אישורי זמן נוסף',
    category: 'work',
    description: 'בקשות לזמן נוסף שממתינות להחלטת לקוח ולסקירת הנהלה.',
    roles: OFFICE,
    resource: 'time_overages',
  },
  {
    href: '/checklists',
    label: 'בדיקות תחזוקה',
    category: 'work',
    description: 'בדיקות התחזוקה המונעת שהטכנאים ממלאים בביקור.',
    roles: OFFICE_AND_SENIOR,
  },

  // 💰 כספים
  {
    href: '/finance',
    label: 'חיובים ותשלומים',
    category: 'finance',
    description: 'חיובים, תשלומים והיתרה הפתוחה של כל סניף.',
    roles: MANAGEMENT,
  },
  /*
   * The owner's own money screen (finding 19, 2026-10-01): global monthly
   * pay per employee, car and benefits. Offered to nobody else, and the API
   * and RLS refuse them anyway.
   */
  {
    href: '/finance/salaries',
    label: 'משכורות',
    category: 'finance',
    description: 'שכר חודשי גלובלי לעובד, רכב והטבות. לעיני הבעלים בלבד.',
    roles: MANAGEMENT,
    resource: 'employee_salaries',
  },
  /*
   * The office records expenses and reads them, never payroll and never a
   * total (owner instruction 2026-09-27, part D; DECISIONS.md §41). The
   * same link, now offered to the role the matrix lets through.
   */
  {
    href: '/expenses',
    label: 'הוצאות',
    category: 'finance',
    description: 'ההוצאות התפעוליות של ארגמן, ורישום הוצאה חדשה.',
    roles: OFFICE,
    resource: 'expenses',
  },
  /*
   * The catalog a site plan is filled in from. Read by the office, which
   * picks from it; edited by management alone (routes/plan-templates.ts).
   */
  {
    href: '/plan-templates',
    label: 'מחירון מסלולים',
    category: 'finance',
    description: 'המסלולים שהעסק מוכר ומחיריהם, לפני מע״מ.',
    roles: OFFICE,
    resource: 'site_plans',
  },
  /*
   * Tiers A/B/C and what each includes (DECISIONS.md §36). Every member of
   * staff reads it; the technician does so in the app, which is where they
   * work. Edited by management alone.
   */
  {
    href: '/maintenance-catalog',
    label: 'מחירון אחזקה',
    category: 'finance',
    description: 'תעריפי האחזקה, ומה כל אחד מהם כולל בשעת עבודה.',
    roles: OFFICE_AND_SENIOR,
    resource: 'maintenance_catalog',
  },

  // 👷 צוות
  {
    href: '/team',
    label: 'הצוות',
    category: 'team',
    description: 'שם, תפקיד וטלפון של כל עובד פעיל — חיוג ווואטסאפ בלחיצה.',
    roles: OFFICE_AND_SENIOR,
    resource: 'team_directory',
  },
  {
    href: '/employees',
    label: 'עובדי ארגמן',
    category: 'team',
    description: 'העובדים הפעילים של ארגמן ותפקידיהם.',
    roles: OFFICE_AND_SENIOR,
  },

  // 🔔 התראות — a standalone main item (fix run 2026-10-01, finding 5).
  {
    href: '/notifications',
    label: 'התראות',
    category: 'notifications',
    description: 'ההתראות שנשלחו אליכם בתוך המערכת, מהחדשה לישנה.',
    roles: OFFICE_AND_SENIOR,
  },

  // ⚙️ מערכת
  {
    href: '/audit',
    label: 'יומן פעולות',
    category: 'system',
    description: 'מי עשה מה ומתי; רישום אינו ניתן לעריכה או למחיקה.',
    roles: MANAGEMENT,
  },
  {
    href: '/reconciliation',
    label: 'עבודה שלא נשלחה',
    category: 'system',
    description: 'שינויים שנשארו בטלפון של טכנאי ולא נשלחו, לבדיקה ולתיעוד.',
    roles: OFFICE,
    resource: 'offline_reconciliation',
  },
];

/** Where the staff shell sends somebody it cannot place: the office's first screen. */
const STAFF_LANDING = '/dashboard';

/** The items a role may reach, in the order they are listed. */
function itemsFor(role: EmployeeRole): NavItem[] {
  return NAV_ITEMS.filter((item) => item.roles.includes(role));
}

/** The first screen a role is offered, in category order; the staff default without one. */
function firstScreenFor(role: EmployeeRole | undefined): string {
  if (role === undefined) return STAFF_LANDING;
  return groupByCategory(itemsFor(role))[0]?.items[0]?.href ?? STAFF_LANDING;
}

/**
 * Where a category heading leads (owner instruction, 2026-09-27, evening:
 * every heading opens a screen of its own).
 *
 * "הבית" leads to the role's own first screen — the dashboard, or for a
 * technician the page that sends them to the app — rather than to a hub of
 * one link. "לקוחות" leads to the customer list itself. Every other category
 * opens its hub.
 */
export function categoryHref(key: NavCategoryKey, role?: EmployeeRole): string {
  if (key === 'home') return firstScreenFor(role);
  if (key === 'notifications') return '/notifications';
  if (key === 'customers') return '/customers';
  return `/areas/${key}`;
}

/**
 * Every category with every item in it, before any role is applied. Its home
 * heading is the staff default; `navigationFor` gives each role its own.
 */
export const NAV_GROUPS: readonly NavGroup[] = groupByCategory(NAV_ITEMS).map((section) => ({
  key: section.category.key,
  title: section.category.label,
  href: categoryHref(section.category.key),
  items: section.items,
}));

/**
 * The groups a role sees, in the categories' order, with every item it may
 * not reach removed and empty groups dropped.
 */
export function navigationFor(role: EmployeeRole | undefined): NavGroup[] {
  if (role === undefined) return [];
  return groupByCategory(itemsFor(role)).map((section) => ({
    key: section.category.key,
    title: section.category.label,
    href: categoryHref(section.category.key, role),
    items: section.items,
  }));
}

/**
 * A role whose entire web navigation is the one page that says the work is
 * in the app (DECISIONS.md §19): today the technician, whose `navigationFor`
 * offers `/in-the-app` and nothing else. Derived from the navigation rather
 * than naming the role, so the hard lock in `app/(app)/layout.tsx` can never
 * disagree with the menu about who works from the web: a senior technician,
 * whose navigation offers the dashboard and the office lists, is not
 * app-only, and stays not app-only however the items move.
 */
export function isAppOnlyRole(role: EmployeeRole): boolean {
  const hrefs = navigationFor(role).flatMap((group) => group.items.map((item) => item.href));
  return hrefs.length > 0 && hrefs.every((href) => href === '/in-the-app');
}

/**
 * The first screen after signing in.
 *
 * A customer lands in the portal (DECISIONS.md section 19). An employee lands
 * on the first screen their navigation offers, which is the dashboard for the
 * office, management and a senior technician, and for a technician the page
 * that sends them to the app — the web is not their work surface (§19).
 *
 * Derived from the navigation rather than listed again, so a role's landing
 * screen cannot drift from the screens that role is offered. An unresolved
 * caller goes to the staff default, where the shell says it could not
 * identify them.
 */
export function landingPathFor(actor: CurrentActor | null): string {
  if (actor === null) return STAFF_LANDING;
  if (actor.actor_type === 'customer_user') return '/portal';
  return navigationFor(actor.role)[0]?.items[0]?.href ?? STAFF_LANDING;
}
