import type { CurrentActor } from '@argaman/api-client';
import type { EmployeeRole, PermissionResource } from '@argaman/shared-types';

/**
 * The staff shell's navigation, filtered by what the signed-in role may reach.
 *
 * The role lists mirror `PERMISSION_MATRIX.md` and exist to keep the interface
 * honest rather than to enforce anything: a link nobody may follow is a link
 * that produces a refusal, and a screen full of those teaches the office to
 * ignore refusals. The API and RLS still decide, twice, whatever is on screen.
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
  /** The roles the matrix lets through to the screen behind this link. */
  roles: readonly EmployeeRole[];
  /**
   * The matrix resource this screen lists, where it is exactly one. When set,
   * every role in `roles` must have read access to it, and a test says so.
   */
  resource?: PermissionResource;
}

export interface NavGroup {
  title: string;
  items: readonly NavItem[];
}

export const NAV_GROUPS: readonly NavGroup[] = [
  {
    title: 'עבודה',
    items: [
      { href: '/in-the-app', label: 'העבודה שלי — באפליקציה', roles: TECHNICIAN },
      { href: '/dashboard', label: 'לוח בקרה', roles: OFFICE_AND_SENIOR },
      { href: '/scheduling', label: 'לוח ביקורים', roles: OFFICE_AND_SENIOR },
      { href: '/tickets', label: 'קריאות', roles: OFFICE_AND_SENIOR },
      { href: '/sos', label: 'קריאות חירום', roles: OFFICE_AND_SENIOR },
      /*
       * The office and management only. `time_overages` is N for a senior
       * technician on every action — read, create and both approvals — so the
       * queue behind this link could only ever refuse them.
       */
      {
        href: '/approvals',
        label: 'אישורי חריגת זמן',
        roles: OFFICE,
        resource: 'time_overages',
      },
      { href: '/quotes', label: 'הצעות מחיר', roles: OFFICE },
    ],
  },
  {
    title: 'לקוחות',
    items: [
      { href: '/crm', label: 'לידים', roles: OFFICE },
      { href: '/crm/import', label: 'ייבוא לידים', roles: MANAGEMENT },
      { href: '/customers', label: 'לקוחות', roles: OFFICE_AND_SENIOR },
      /*
       * The catalog a site plan is filled in from. Read by the office, which
       * picks from it; edited by management alone (routes/plan-templates.ts).
       */
      {
        href: '/plan-templates',
        label: 'מחירון מסלולים',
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
        roles: OFFICE_AND_SENIOR,
        resource: 'maintenance_catalog',
      },
      { href: '/customer-users', label: 'משתמשי לקוח', roles: OFFICE },
    ],
  },
  {
    title: 'כספים',
    items: [
      { href: '/finance', label: 'חיובים ותשלומים', roles: MANAGEMENT },
      /*
       * The office records expenses and reads them, never payroll and never a
       * total (owner instruction 2026-09-27, part D; DECISIONS.md §41). The
       * same link, now offered to the role the matrix lets through.
       */
      { href: '/expenses', label: 'הוצאות', roles: OFFICE, resource: 'expenses' },
    ],
  },
  {
    title: 'מערכת',
    items: [
      { href: '/notifications', label: 'התראות', roles: OFFICE_AND_SENIOR },
      { href: '/checklists', label: 'רשימות בדיקה', roles: OFFICE_AND_SENIOR },
      { href: '/employees', label: 'צוות', roles: OFFICE_AND_SENIOR },
      { href: '/audit', label: 'יומן פעולות', roles: MANAGEMENT },
      {
        href: '/reconciliation',
        label: 'עבודה שלא סונכרנה',
        roles: OFFICE,
        resource: 'offline_reconciliation',
      },
    ],
  },
];

/** The groups a role sees, with every item it may not reach removed and empty groups dropped. */
export function navigationFor(role: EmployeeRole | undefined): NavGroup[] {
  if (role === undefined) return [];
  return NAV_GROUPS.map((group) => ({
    title: group.title,
    items: group.items.filter((item) => item.roles.includes(role)),
  })).filter((group) => group.items.length > 0);
}

/** Where the staff shell sends somebody it cannot place: the office's first screen. */
const STAFF_LANDING = '/dashboard';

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
