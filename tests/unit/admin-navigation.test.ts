import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import type { CurrentActor } from '@argaman/api-client';
import { NAV_CATEGORY_KEYS, navCategory } from '@argaman/client-core';
import type { NavCategoryKey } from '@argaman/client-core';
import { EMPLOYEE_ROLES, employeePermissionScope } from '@argaman/shared-types';
import type { EmployeeRole, PermissionResource } from '@argaman/shared-types';

import {
  NAV_GROUPS,
  NAV_ITEMS,
  categoryHref,
  landingPathFor,
  navigationFor,
} from '../../apps/admin-web/src/lib/navigation.ts';

/**
 * The staff navigation against the permission matrix.
 *
 * QA finding D5: the overage queue was offered to a senior technician, whom
 * the matrix gives no access to `time_overages` at all — not read, not create,
 * not either approval. The link could only ever lead to a refusal. The fix
 * changes the link, not the matrix.
 */

const hrefsFor = (role: EmployeeRole) =>
  navigationFor(role).flatMap((group) => group.items.map((item) => item.href));

describe('the overage approvals link', () => {
  it('is not offered to a senior technician, whom the matrix gives no read on time_overages', () => {
    expect(employeePermissionScope('senior_technician', 'time_overages', 'read')).toBe('none');
    expect(hrefsFor('senior_technician')).not.toContain('/approvals');
  });

  it('is still offered to the office and to management', () => {
    expect(hrefsFor('office_staff')).toContain('/approvals');
    expect(hrefsFor('owner_admin')).toContain('/approvals');
  });

  it('is not offered to a technician either', () => {
    expect(hrefsFor('technician')).not.toContain('/approvals');
  });
});

describe('every link that names its matrix resource', () => {
  const declared = NAV_GROUPS.flatMap((group) => group.items).filter(
    (item) => item.resource !== undefined,
  );

  it('exists, so this check is not vacuous', () => {
    expect(declared.map((item) => item.href)).toContain('/approvals');
  });

  it('is never offered to a role the matrix gives no read on that resource', () => {
    // A subset, not an equality: a technician may read their own overages and
    // is still not sent to the office's queue of everybody's. What may never
    // happen is a link to a resource the role cannot read at all.
    for (const item of declared) {
      const blind = item.roles.filter(
        (role) => employeePermissionScope(role, item.resource!, 'read') === 'none',
      );
      expect(blind, item.href).toEqual([]);
    }
  });
});

describe('the navigation a role is given', () => {
  it('drops a group with nothing in it, and gives an unidentified caller nothing', () => {
    expect(navigationFor(undefined)).toEqual([]);
    for (const role of EMPLOYEE_ROLES) {
      for (const group of navigationFor(role)) expect(group.items.length).toBeGreaterThan(0);
    }
  });
});

/**
 * The first screen after signing in.
 *
 * The root page used to send every employee to `/dashboard`, and the
 * dashboard is not in a technician's navigation: they landed on a screen made
 * of six refusals. The rule now comes from the navigation itself, so a role
 * lands on the first screen it is offered, and both the root page and the
 * dashboard use the one helper.
 */

// The helper reads the actor type and, for staff, the role; the fixtures carry
// exactly that.
const employee = (role: EmployeeRole): CurrentActor =>
  ({ actor_type: 'employee', role }) as CurrentActor;

const customer = { actor_type: 'customer_user' } as CurrentActor;

describe('the landing screen', () => {
  it('sends a technician to the page that says the work is in the app, and offers nothing else', () => {
    // DECISIONS.md §19 and the owner's decision of 2026-09-23: a technician
    // works from the app; the web gives them one page that says so (F-04).
    expect(landingPathFor(employee('technician'))).toBe('/in-the-app');
    expect(hrefsFor('technician')).toEqual(['/in-the-app']);
  });

  it('offers the global search box only to the roles the matrix lets search (F-03)', () => {
    expect(employeePermissionScope('technician', 'global_search', 'read')).toBe('none');
    for (const role of ['owner_admin', 'office_staff', 'senior_technician'] as const) {
      expect(employeePermissionScope(role, 'global_search', 'read'), role).not.toBe('none');
    }
  });

  it('sends the office, management and a senior technician to the dashboard', () => {
    for (const role of ['owner_admin', 'office_staff', 'senior_technician'] as const) {
      expect(landingPathFor(employee(role)), role).toBe('/dashboard');
    }
  });

  it('sends a customer to the portal, and an unresolved caller to the staff default', () => {
    expect(landingPathFor(customer)).toBe('/portal');
    expect(landingPathFor(null)).toBe('/dashboard');
  });

  it('never sends an employee to a screen their navigation does not offer', () => {
    for (const role of EMPLOYEE_ROLES) {
      expect(hrefsFor(role), role).toContain(landingPathFor(employee(role)));
    }
  });

  it('is the one rule both the root page and the dashboard apply', () => {
    const app = fileURLToPath(new URL('../../apps/admin-web/src/app/', import.meta.url));
    const root = readFileSync(`${app}page.tsx`, 'utf8');
    const dashboard = readFileSync(`${app}(app)/dashboard/page.tsx`, 'utf8');
    expect(root).toContain('redirect(landingPathFor(actor))');
    expect(root).not.toContain("'/dashboard'");
    // Before any data read: the redirect comes ahead of the Promise.all.
    expect(dashboard.indexOf('landingPathFor(actor)')).toBeGreaterThan(0);
    expect(dashboard.indexOf('landingPathFor(actor)')).toBeLessThan(
      dashboard.indexOf('Promise.all'),
    );
  });
});

/**
 * The seven categories (owner instruction, 2026-09-27, evening).
 *
 * The menu went from four flat groups to seven categories, and the owner's
 * condition was that nothing else moves: no item is added or removed, every
 * item keeps the roles and the resource it had, and each role is offered
 * exactly the screens it was offered before. The tables below are the menu as
 * it stood before the change, written out rather than derived, so the
 * comparison cannot follow the code it checks.
 */

const OFFICE_AND_SENIOR_BEFORE = ['owner_admin', 'senior_technician', 'office_staff'] as const;
const OFFICE_BEFORE = ['owner_admin', 'office_staff'] as const;
const MANAGEMENT_BEFORE = ['owner_admin'] as const;

/** Every item of the old four groups: its label, its roles and its resource. */
const BEFORE: Readonly<
  Record<string, { label: string; roles: readonly EmployeeRole[]; resource?: PermissionResource }>
> = {
  '/in-the-app': { label: 'העבודה שלי — באפליקציה', roles: ['technician'] },
  '/dashboard': { label: 'לוח בקרה', roles: OFFICE_AND_SENIOR_BEFORE },
  '/scheduling': { label: 'לוח ביקורים', roles: OFFICE_AND_SENIOR_BEFORE },
  '/tickets': { label: 'תקלות', roles: OFFICE_AND_SENIOR_BEFORE },
  '/sos': { label: 'קריאות חירום', roles: OFFICE_AND_SENIOR_BEFORE },
  '/approvals': { label: 'אישורי חריגת זמן', roles: OFFICE_BEFORE, resource: 'time_overages' },
  '/quotes': { label: 'הצעות מחיר', roles: OFFICE_BEFORE },
  '/crm': { label: 'לידים', roles: OFFICE_BEFORE },
  '/crm/import': { label: 'ייבוא לידים', roles: MANAGEMENT_BEFORE },
  '/customers': { label: 'לקוחות', roles: OFFICE_AND_SENIOR_BEFORE },
  '/plan-templates': { label: 'מחירון מסלולים', roles: OFFICE_BEFORE, resource: 'site_plans' },
  '/maintenance-catalog': {
    label: 'מחירון אחזקה',
    roles: OFFICE_AND_SENIOR_BEFORE,
    resource: 'maintenance_catalog',
  },
  '/customer-users': { label: 'משתמשי לקוח', roles: OFFICE_BEFORE },
  // Added 2026-09-28 (design round, owner item 12ב): the team directory. The
  // one addition since the categories change, on the owner's instruction.
  '/team': { label: 'הצוות', roles: OFFICE_AND_SENIOR_BEFORE, resource: 'team_directory' },
  '/finance': { label: 'חיובים ותשלומים', roles: MANAGEMENT_BEFORE },
  '/expenses': { label: 'הוצאות', roles: OFFICE_BEFORE, resource: 'expenses' },
  '/notifications': { label: 'התראות', roles: OFFICE_AND_SENIOR_BEFORE },
  '/checklists': { label: 'רשימות בדיקה', roles: OFFICE_AND_SENIOR_BEFORE },
  '/employees': { label: 'צוות', roles: OFFICE_AND_SENIOR_BEFORE },
  '/audit': { label: 'יומן פעולות', roles: MANAGEMENT_BEFORE },
  '/reconciliation': {
    label: 'עבודה שלא סונכרנה',
    roles: OFFICE_BEFORE,
    resource: 'offline_reconciliation',
  },
};

/** What each role was offered before the change, as a set. */
const OFFERED_BEFORE: Readonly<Record<EmployeeRole, readonly string[]>> = {
  owner_admin: [
    '/dashboard',
    '/scheduling',
    '/tickets',
    '/sos',
    '/approvals',
    '/quotes',
    '/crm',
    '/crm/import',
    '/customers',
    '/plan-templates',
    '/maintenance-catalog',
    '/customer-users',
    '/team',
    '/finance',
    '/expenses',
    '/notifications',
    '/checklists',
    '/employees',
    '/audit',
    '/reconciliation',
  ],
  office_staff: [
    '/dashboard',
    '/scheduling',
    '/tickets',
    '/sos',
    '/approvals',
    '/quotes',
    '/crm',
    '/customers',
    '/plan-templates',
    '/maintenance-catalog',
    '/customer-users',
    '/team',
    '/expenses',
    '/notifications',
    '/checklists',
    '/employees',
    '/reconciliation',
  ],
  senior_technician: [
    '/dashboard',
    '/scheduling',
    '/tickets',
    '/sos',
    '/customers',
    '/maintenance-catalog',
    '/notifications',
    '/checklists',
    '/employees',
    '/team',
  ],
  technician: ['/in-the-app'],
};

/**
 * Added after the grouping snapshot, each by the owner's own word. The fix
 * run of 2026-10-01: the salaries screen (finding 19), the owner's alone.
 */
const ADDED_SINCE: Readonly<
  Record<string, { label: string; roles: readonly EmployeeRole[]; resource?: string }>
> = {
  '/finance/salaries': {
    label: 'משכורות',
    roles: ['owner_admin'],
    resource: 'employee_salaries',
  },
};
const CURRENT: typeof ADDED_SINCE = { ...BEFORE, ...ADDED_SINCE };

/** The owner's seven categories and what goes under each, in order. */
// The fix run of 2026-10-01: "התראות" stands alone (finding 5) and
// "משתמשי לקוח" sits beside the customer list (finding 9).
const CATEGORY_ITEMS: Readonly<Record<NavCategoryKey, readonly string[]>> = {
  home: ['/in-the-app', '/dashboard'],
  notifications: ['/notifications'],
  work: ['/scheduling', '/tickets', '/sos', '/approvals', '/checklists'],
  sales: ['/crm', '/quotes', '/crm/import'],
  customers: ['/customers', '/customer-users'],
  finance: [
    '/finance',
    '/finance/salaries',
    '/expenses',
    '/plan-templates',
    '/maintenance-catalog',
  ],
  team: ['/team', '/employees'],
  system: ['/audit', '/reconciliation'],
};

const sorted = (values: Iterable<string>) => [...values].sort();

describe('the seven categories change nothing about who is offered what', () => {
  it('the before-sets agree with the before-table they were read from', () => {
    for (const role of EMPLOYEE_ROLES) {
      const fromTable = Object.entries(BEFORE)
        .filter(([, item]) => item.roles.includes(role))
        .map(([href]) => href);
      expect(sorted(OFFERED_BEFORE[role]), role).toEqual(sorted(fromTable));
    }
  });

  it('offers every role exactly the screens it was offered before', () => {
    for (const role of EMPLOYEE_ROLES) {
      const offered = hrefsFor(role);
      expect(new Set(offered).size, `${role}: no screen twice`).toBe(offered.length);
      const added = Object.entries(ADDED_SINCE)
        .filter(([, item]) => item.roles.includes(role))
        .map(([href]) => href);
      expect(sorted(offered), role).toEqual(sorted([...OFFERED_BEFORE[role], ...added]));
    }
  });

  it('keeps every item, adding only what the owner later asked for by name', () => {
    expect(sorted(NAV_ITEMS.map((item) => item.href))).toEqual(sorted(Object.keys(CURRENT)));
    expect(sorted(NAV_GROUPS.flatMap((group) => group.items.map((item) => item.href)))).toEqual(
      sorted(Object.keys(CURRENT)),
    );
  });

  it("keeps every item's roles and resource exactly as they were", () => {
    for (const item of NAV_ITEMS) {
      const before = CURRENT[item.href]!;
      expect(sorted(item.roles), item.href).toEqual(sorted(before.roles));
      expect(item.resource, item.href).toBe(before.resource);
    }
  });

  it('renames the two the owner asked for plus the wording round, and no others', () => {
    // Round 2b items 3 and 10ו (2026-09-29): the approvals queue speaks of
    // extra time rather than "חריגת זמן", the checklists are "בדיקות תחזוקה",
    // and the sync vocabulary left the interface.
    const renamed = NAV_ITEMS.filter((item) => item.label !== CURRENT[item.href]!.label).map(
      (item) => [item.href, item.label],
    );
    expect(renamed).toEqual([
      ['/customers', 'רשימת לקוחות'],
      ['/approvals', 'אישורי זמן נוסף'],
      ['/checklists', 'בדיקות תחזוקה'],
      ['/employees', 'עובדי ארגמן'],
      ['/reconciliation', 'עבודה שלא נשלחה'],
    ]);
  });

  it('gives every item a sentence for its hub', () => {
    for (const item of NAV_ITEMS) expect(item.description.trim(), item.href).not.toBe('');
  });
});

describe('the categories', () => {
  it('are all seven, in the shared order, each headed by its label', () => {
    expect(NAV_GROUPS.map((group) => group.key)).toEqual([...NAV_CATEGORY_KEYS]);
    for (const group of NAV_GROUPS) {
      expect(group.title, group.key).toBe(navCategory(group.key).label);
    }
  });

  it('hold the items the owner named, in the order he named them', () => {
    for (const group of NAV_GROUPS) {
      expect(
        group.items.map((item) => item.href),
        group.key,
      ).toEqual(CATEGORY_ITEMS[group.key]);
      for (const item of group.items) expect(item.category, item.href).toBe(group.key);
    }
  });

  it('reach every role in the shared order, with no empty heading', () => {
    for (const role of EMPLOYEE_ROLES) {
      const keys = navigationFor(role).map((group) => group.key);
      expect(keys, role).toEqual(NAV_CATEGORY_KEYS.filter((key) => keys.includes(key)));
      for (const group of navigationFor(role)) {
        expect(group.items.length, `${role} ${group.key}`).toBeGreaterThan(0);
        expect(group.title).toBe(navCategory(group.key).label);
      }
    }
  });

  it('show each role the headings it has something under, and no others', () => {
    const keysFor = (role: EmployeeRole) => navigationFor(role).map((group) => group.key);
    expect(keysFor('owner_admin')).toEqual([...NAV_CATEGORY_KEYS]);
    expect(keysFor('office_staff')).toEqual([...NAV_CATEGORY_KEYS]);
    expect(keysFor('senior_technician')).toEqual([
      'home',
      'notifications',
      'work',
      'customers',
      'finance',
      'team',
    ]);
    expect(keysFor('technician')).toEqual(['home']);
  });

  it("lead home to the role's own first screen, customers to the list, the rest to a hub", () => {
    for (const role of EMPLOYEE_ROLES) {
      for (const group of navigationFor(role)) {
        const expected =
          group.key === 'home'
            ? landingPathFor(employee(role))
            : group.key === 'notifications'
              ? '/notifications'
              : group.key === 'customers'
                ? '/customers'
                : `/areas/${group.key}`;
        expect(group.href, `${role} ${group.key}`).toBe(expected);
        expect(categoryHref(group.key, role)).toBe(expected);
      }
    }
    expect(NAV_GROUPS.find((group) => group.key === 'home')?.href).toBe('/dashboard');
  });
});

/**
 * Every link in the menu reaches a page that exists.
 *
 * Resolved against the app directory the way Next routes it: a literal folder
 * wins, a `[param]` folder takes any segment. Items must resolve to literal
 * pages; a heading may also resolve to the category hub.
 */

const APP_DIR = fileURLToPath(new URL('../../apps/admin-web/src/app/', import.meta.url));

function pageFileFor(root: string, href: string): string | null {
  let directory = path.join(APP_DIR, root);
  for (const segment of href.split('/').filter((part) => part !== '')) {
    const folders = readdirSync(directory, { withFileTypes: true }).filter((entry) =>
      entry.isDirectory(),
    );
    const next =
      folders.find((entry) => entry.name === segment) ??
      folders.find((entry) => /^\[[^.\]]+\]$/.test(entry.name));
    if (next === undefined) return null;
    directory = path.join(directory, next.name);
  }
  const page = path.join(directory, 'page.tsx');
  return existsSync(page) ? path.relative(APP_DIR, page).replaceAll('\\', '/') : null;
}

const HUB = '(app)/areas/[category]/page.tsx';

describe('every heading and every item', () => {
  it('resolves as Next would resolve it', () => {
    expect(pageFileFor('(app)', '/areas/sales')).toBe(HUB);
    expect(pageFileFor('(app)', '/crm/import')).toBe('(app)/crm/import/page.tsx');
    expect(pageFileFor('(app)', '/no-such-screen')).toBeNull();
  });

  it('maps to a page file, for every role', () => {
    const groups = [...NAV_GROUPS, ...EMPLOYEE_ROLES.flatMap((role) => navigationFor(role))];
    for (const group of groups) {
      const heading = pageFileFor('(app)', group.href);
      expect(heading, group.href).not.toBeNull();
      if (group.href.startsWith('/areas/')) expect(heading, group.href).toBe(HUB);
      else expect(heading, group.href).not.toContain('[');

      for (const item of group.items) {
        const page = pageFileFor('(app)', item.href);
        expect(page, item.href).not.toBeNull();
        expect(page, item.href).not.toContain('[');
      }
    }
  });

  it('is a link in the menu: the heading, and every item under it', () => {
    const menu = readFileSync(
      fileURLToPath(new URL('../../apps/admin-web/src/components/staff-nav.tsx', import.meta.url)),
      'utf8',
    );
    expect(menu).toContain('navigationFor(employee?.role)');
    expect(menu).toContain('href={group.href}');
    expect(menu).toContain('group.items.map(');
  });

  it('opens a hub that lists what the menu gives the role, and nothing else', () => {
    const hub = readFileSync(path.join(APP_DIR, HUB), 'utf8');
    expect(hub).toContain('navigationFor(asEmployee(actor)?.role)');
    expect(hub).toContain('redirect(landingPathFor(actor))');
    expect(hub).toContain("redirect('/customers')");
    expect(hub).toContain('notFound()');
  });
});
