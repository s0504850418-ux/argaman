import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { NAV_CATEGORIES, NAV_CATEGORY_KEYS } from '@argaman/client-core';
import type { NavSection } from '@argaman/client-core';
import { EMPLOYEE_ROLES } from '@argaman/shared-types';

import {
  FIELD_MENU,
  OFFICE_MENU,
  OWNER_MENU,
  OWNER_SEARCH,
  PORTAL_MENU,
  categoryHref,
  fieldMenu,
  inboxHref,
  menuSection,
  portalMenuFor,
  staffMenuFor,
} from '../../apps/mobile-app/src/lib/navigation.ts';
import type { MenuItem, MenuSurface } from '../../apps/mobile-app/src/lib/navigation.ts';

/**
 * The phone's menus under the seven categories (owner instruction,
 * 2026-09-27, evening): only a reorganisation. No item is lost, no role gains
 * one, each keeps its label and its tone but for the three the owner renamed,
 * and every button and every heading leads to a screen that exists.
 *
 * "Before" is the home screens at e779272, the commit before the menus were
 * grouped, read off `git show e779272:apps/mobile-app/app/<surface>/index.tsx`
 * and written down here: once the screens render the menu, their source no
 * longer lists the buttons to compare with.
 */

const APP = fileURLToPath(new URL('../../apps/mobile-app/app/', import.meta.url));
const REPO = fileURLToPath(new URL('../../', import.meta.url));

const source = (path: string) => readFileSync(join(REPO, path), 'utf8');

const items = (sections: readonly NavSection<MenuItem>[]) =>
  sections.flatMap((section) => section.items);
const hrefs = (sections: readonly NavSection<MenuItem>[]) =>
  items(sections).map((item) => item.href);

/** The owner's "כל האזורים" at e779272, in its order, with its labels; every button secondary. */
const OWNER_BLOCK_BEFORE: readonly (readonly [string, string])[] = [
  ['/staff/search', 'חיפוש'],
  ['/staff/tickets', 'תקלות'],
  ['/staff/visits', 'לוח ביקורים'],
  ['/staff/customers', 'לקוחות'],
  ['/staff/finance', 'כספים'],
  ['/staff/expenses', 'הוצאות'],
  ['/staff/sos', 'קריאות חירום'],
  ['/staff/quotes', 'הצעות מחיר'],
  ['/staff/approvals', 'אישורי חריגת זמן'],
  ['/staff/crm', 'לידים'],
  ['/staff/crm/import', 'ייבוא לידים'],
  ['/staff/plan-templates', 'מחירון מסלולים'],
  ['/staff/maintenance-catalog', 'מחירון אחזקה'],
  ['/staff/customer-users', 'משתמשי לקוח'],
  ['/staff/expenses/imports', 'ייבוא הוצאות'],
  ['/staff/checklists', 'רשימות בדיקה'],
  ['/staff/employees', 'צוות'],
  ['/staff/audit', 'יומן פעולות'],
  ['/staff/reconciliation', 'עבודה שלא סונכרנה'],
];

/** The owner's home at e779272 also opened the inbox, from a button above the tiles. */
const OWNER_ROUTES_BEFORE = new Set([
  ...OWNER_BLOCK_BEFORE.map(([href]) => href),
  '/staff/notifications',
]);

/**
 * Added since: the team directory (owner instruction, 2026-09-28, item 12ב) —
 * the one screen added to the menus after the grouping, for every staff role.
 */
const ADDED_2026_09_28 = ['/staff/team'];
/** The fix run of 2026-10-01: salaries, the owner's own money screen (finding 19). */
const ADDED_2026_10_01 = ['/staff/finance/salaries'];
const OWNER_ROUTES_NOW = new Set([
  ...OWNER_ROUTES_BEFORE,
  ...ADDED_2026_09_28,
  ...ADDED_2026_10_01,
]);

/**
 * The three the owner renamed at the grouping, plus the wording round
 * (round 2b items 3 and 10ו, 2026-09-29): the approvals queue speaks of
 * extra time rather than "חריגת זמן", the checklists are "בדיקות תחזוקה",
 * and the sync vocabulary left the interface. Every other label stays.
 */
const RELABELLED: Readonly<Record<string, string>> = {
  '/staff/customers': 'רשימת לקוחות',
  '/staff/finance': 'חיובים ותשלומים',
  '/staff/employees': 'עובדי ארגמן',
  '/staff/approvals': 'אישורי זמן נוסף',
  '/staff/checklists': 'בדיקות תחזוקה',
  '/staff/reconciliation': 'עבודה שלא נשלחה',
};

describe("the owner's menu", () => {
  const menu = staffMenuFor('owner_admin');

  it('offers, with search beside it, the routes the home offered before plus the team directory', () => {
    expect(OWNER_BLOCK_BEFORE).toHaveLength(19);
    expect(OWNER_ROUTES_NOW.size).toBe(22);

    const offered = [...hrefs(menu), OWNER_SEARCH.href];
    expect(new Set(offered)).toEqual(OWNER_ROUTES_NOW);
    // Each route once: nothing doubled to fill a category.
    expect(offered).toHaveLength(OWNER_ROUTES_NOW.size);
    expect(hrefs(menu)).not.toContain('/staff/search');
    expect(OWNER_SEARCH).toEqual({ href: '/staff/search', label: 'חיפוש' });
  });

  it('keeps every label but the three the owner renamed, and every button secondary', () => {
    for (const [href, before] of OWNER_BLOCK_BEFORE) {
      if (href === '/staff/search') continue;
      const item = OWNER_MENU.find((candidate) => candidate.href === href);
      expect(item?.label, href).toBe(RELABELLED[href] ?? before);
    }
    for (const item of OWNER_MENU) expect(item.tone ?? 'secondary', item.href).toBe('secondary');
  });

  it('names the inbox "התראות", a standalone main item (finding 5, 2026-10-01)', () => {
    expect(OWNER_MENU.find((item) => item.href === '/staff/notifications')).toMatchObject({
      category: 'notifications',
      href: '/staff/notifications',
      label: 'התראות',
    });
  });

  it('groups the items as the owner listed them', () => {
    const grouped = Object.fromEntries(
      menu.map((section) => [section.category.key, section.items.map((item) => item.href)]),
    );
    // The fix run of 2026-10-01: "התראות" stands alone (finding 5) and
    // "משתמשי לקוח" sits beside the customer list (finding 9).
    expect(grouped).toEqual({
      notifications: ['/staff/notifications'],
      work: [
        '/staff/visits',
        '/staff/tickets',
        '/staff/sos',
        '/staff/approvals',
        '/staff/checklists',
      ],
      sales: ['/staff/crm', '/staff/quotes', '/staff/crm/import'],
      customers: ['/staff/customers', '/staff/customer-users'],
      finance: [
        '/staff/finance',
        '/staff/finance/salaries',
        '/staff/expenses',
        '/staff/expenses/imports',
        '/staff/plan-templates',
        '/staff/maintenance-catalog',
      ],
      team: ['/staff/team', '/staff/employees'],
      system: ['/staff/audit', '/staff/reconciliation'],
    });
    // And the sections come in the owner's order (finding 9).
    expect(menu.map((section) => section.category.key)).toEqual([
      'notifications',
      'work',
      'sales',
      'customers',
      'finance',
      'team',
      'system',
    ]);
  });
});

describe("the office's menu", () => {
  it('is the inbox, expenses and the team directory for the office role', () => {
    const menu = staffMenuFor('office_staff');
    expect(new Set(hrefs(menu))).toEqual(
      new Set(['/staff/notifications', '/staff/expenses', '/staff/team']),
    );
    expect(items(menu)).toHaveLength(3);
    // The inbox kept the primary tone it had; the rest the secondary.
    const tone = (href: string) =>
      items(menu).find((item) => item.href === href)?.tone ?? 'secondary';
    expect(tone('/staff/notifications')).toBe('primary');
    expect(tone('/staff/expenses')).toBe('secondary');
    // In the fixed order: the standalone inbox first, then finance, then team.
    expect(items(menu).map((item) => item.label)).toEqual(['התראות', 'הוצאות', 'הצוות']);
  });

  it('keeps expenses from anyone else who reaches the office home, as before', () => {
    for (const role of [...EMPLOYEE_ROLES.filter((it) => it !== 'owner_admin'), null]) {
      if (role === 'office_staff') continue;
      expect(hrefs(staffMenuFor(role)), String(role)).toEqual([
        '/staff/notifications',
        '/staff/team',
      ]);
    }
    expect(OFFICE_MENU).toHaveLength(3);
  });

  it('carries the unread count on the drawer row itself (the badge), not in a label', () => {
    // inboxLabel left with the old home screens; the drawer's "התראות" row
    // wears the count as a badge (side-menu.tsx).
    expect(inboxHref('staff')).toBe('/staff/notifications');
  });
});

describe('the field menu', () => {
  it('is the buttons the day screen had plus the team directory and the inbox, with their labels and tones', () => {
    expect(
      items(fieldMenu()).map(({ href, label, tone }) => [href, label, tone ?? 'secondary']),
    ).toEqual([
      // "התראות" leads, a standalone main item (finding 5, 2026-10-01).
      ['/field/notifications', 'התראות', 'secondary'],
      ['/field/sos', 'קריאות חירום', 'danger'],
      ['/field/catalog', 'מה נכלל — מחירון אחזקה', 'secondary'],
      ['/field/team', 'הצוות', 'secondary'],
      // Maestro's technician-offline flow taps this label (round 2b item 3:
      // the sync vocabulary left the interface). It exists exactly once —
      // the drawer's hard-coded bottom copy is gone (round 2c item 14).
      ['/field/sync', 'עבודה שממתינה לשליחה', 'secondary'],
    ]);
    expect(FIELD_MENU).toHaveLength(5);
    expect(fieldMenu().map((section) => section.category.key)).toEqual([
      'notifications',
      'work',
      'finance',
      'team',
      'system',
    ]);
    // The technician's drawer renders these as one flat list, no headings
    // (finding 6); a senior technician keeps the grouped drawer.
    const drawer = readFileSync(join(REPO, 'apps/mobile-app/src/components/side-menu.tsx'), 'utf8');
    expect(drawer).toContain("surface === 'field' && role === 'technician'");
  });
});

describe('the portal menu', () => {
  const OWNER_SIX = [
    // "התראות" leads, a standalone main item (finding 5, 2026-10-01).
    ['/portal/notifications', 'התראות'],
    ['/portal/sos', 'קריאות חירום'],
    ['/portal/approvals', 'אישורי תוספת זמן'],
    ['/portal/finance', 'חיובים ויתרה'],
    ['/portal/plan', 'המסלול שלי'],
    ['/portal/team', 'משתמשים והרשאות'],
  ];

  it('gives the account owner the six items "עוד באזור האישי" gave them', () => {
    const menu = portalMenuFor(true);
    expect(items(menu).map(({ href, label }) => [href, label])).toEqual(OWNER_SIX);
    for (const item of items(menu)) expect(item.tone ?? 'secondary', item.href).toBe('secondary');
    expect(PORTAL_MENU).toHaveLength(6);
  });

  it('gives a site employee the two every customer user had, and nothing of the owner’s', () => {
    expect(new Set(hrefs(portalMenuFor(false)))).toEqual(
      new Set(['/portal/sos', '/portal/notifications']),
    );
    expect(items(portalMenuFor(false))).toHaveLength(2);
  });
});

/** Every menu a role can be shown. */
const EVERY_MENU: readonly (readonly [string, MenuSurface, NavSection<MenuItem>[]])[] = [
  ...EMPLOYEE_ROLES.map(
    (role) =>
      [`staff:${role}`, 'staff', staffMenuFor(role)] as [
        string,
        MenuSurface,
        NavSection<MenuItem>[],
      ],
  ),
  ['staff:none', 'staff', staffMenuFor(null)],
  ['field', 'field', fieldMenu()],
  ['portal:owner', 'portal', portalMenuFor(true)],
  ['portal:employee', 'portal', portalMenuFor(false)],
];

describe('the categories', () => {
  it('come in the fixed order, never empty, and never as "הבית" on a home screen', () => {
    for (const [name, , menu] of EVERY_MENU) {
      const keys = menu.map((section) => section.category.key);
      const order = keys.map((key) => NAV_CATEGORY_KEYS.indexOf(key));
      expect(order, name).toEqual([...order].sort((left, right) => left - right));
      expect(new Set(keys).size, name).toBe(keys.length);
      expect(keys, name).not.toContain('home');
      for (const section of menu) {
        expect(section.items.length, `${name} ${section.category.key}`).toBeGreaterThan(0);
        expect(NAV_CATEGORIES, name).toContain(section.category);
      }
    }
  });

  it("head a hub on each surface, and the home category is the surface's home", () => {
    expect(categoryHref('staff', 'work')).toBe('/staff/areas/work');
    expect(categoryHref('field', 'system')).toBe('/field/areas/system');
    expect(categoryHref('portal', 'finance')).toBe('/portal/areas/finance');
    expect(categoryHref('portal', 'home')).toBe('/portal');
    // As on the web: the customers category is the customer list itself.
    expect(categoryHref('staff', 'customers')).toBe('/staff/customers');
  });

  it("give a hub only the role's own section, and nothing for the rest", () => {
    expect(hrefs([menuSection(staffMenuFor('office_staff'), 'finance')!])).toEqual([
      '/staff/expenses',
    ]);
    expect(menuSection(staffMenuFor('office_staff'), 'sales')).toBeNull();
    expect(menuSection(portalMenuFor(false), 'finance')).toBeNull();
    expect(menuSection(staffMenuFor('owner_admin'), 'no-such-category')).toBeNull();
    expect(menuSection(fieldMenu(), undefined)).toBeNull();
  });
});

/**
 * The file expo-router serves an href from, or null: an exact segment wins,
 * then a `[param]` file or directory; a directory ends at its index.
 */
function routeFile(directory: string, segments: readonly string[]): string | null {
  const [head, ...rest] = segments;
  if (head === undefined) {
    const index = join(directory, 'index.tsx');
    return existsSync(index) ? index : null;
  }
  const names = readdirSync(directory);
  const dynamic = names.filter((name) => /^\[[^\]]+\](\.tsx)?$/.test(name));
  for (const name of [head, `${head}.tsx`, ...dynamic]) {
    if (!names.includes(name)) continue;
    const full = join(directory, name);
    if (statSync(full).isDirectory()) {
      const found = routeFile(full, rest);
      if (found !== null) return found;
    } else if (rest.length === 0 && name.endsWith('.tsx')) {
      return full;
    }
  }
  return null;
}

const resolves = (href: string) =>
  routeFile(
    APP,
    href
      .split('?')[0]!
      .split('/')
      .filter((segment) => segment !== ''),
  );

describe('every button and every heading', () => {
  it('reads the route files as expo-router does, so this check is not vacuous', () => {
    expect(resolves('/staff/areas/work')).toBe(join(APP, 'staff', 'areas', '[category].tsx'));
    expect(resolves('/staff/expenses/imports')).toBe(
      join(APP, 'staff', 'expenses', 'imports', 'index.tsx'),
    );
    expect(resolves('/field/sync')).toBe(join(APP, 'field', 'sync.tsx'));
    expect(resolves('/staff/no-such-screen')).toBeNull();
  });

  it('leads to a screen that exists', () => {
    const everyItem = [...OWNER_MENU, OWNER_SEARCH, ...OFFICE_MENU, ...FIELD_MENU, ...PORTAL_MENU];
    for (const item of everyItem) expect(resolves(item.href), item.href).not.toBeNull();

    for (const surface of ['staff', 'field', 'portal'] as const) {
      for (const key of NAV_CATEGORY_KEYS) {
        const href = categoryHref(surface, key);
        expect(resolves(href), href).not.toBeNull();
      }
    }
  });

  it('is registered with its surface: each stack names the hub', () => {
    for (const surface of ['staff', 'field', 'portal']) {
      expect(source(`apps/mobile-app/app/${surface}/_layout.tsx`), surface).toContain(
        '<Stack.Screen name="areas/[category]"',
      );
    }
  });
});

describe('every menu item', () => {
  it('carries the one-line description its hub row explains itself with (round 2c item 11)', () => {
    for (const item of [...OWNER_MENU, ...OFFICE_MENU, ...FIELD_MENU, ...PORTAL_MENU]) {
      expect(item.description, item.href).toBeTruthy();
    }
  });
});

describe('the screens', () => {
  it('render these menus in the side menu, deciding the role as the homes always have', () => {
    // Since the design round (owner instruction, 2026-09-28, items 6–7) the
    // menus live in the drawer behind every header, not as a flat list at
    // the foot of a home screen; the drawer reads the same three lists.
    const drawer = source('apps/mobile-app/src/components/side-menu.tsx');
    expect(drawer).toContain('fieldMenu()');
    expect(drawer).toContain('portalMenuFor(isAccountOwner(actor))');
    expect(drawer).toContain('staffMenuFor(role)');
    // The unsent-work row is a menu item, once per role — never a second,
    // hard-coded copy at the drawer's foot, and never a reconciliation row
    // for the office, whose role that screen refuses (round 2c item 14).
    expect(drawer).not.toContain('unsyncedRow');
    expect(hrefs(staffMenuFor('office_staff'))).not.toContain('/staff/reconciliation');

    expect(source('apps/mobile-app/app/staff/areas/[category].tsx')).toContain(
      'sections={staffMenuFor(employee?.role ?? null)}',
    );
    expect(source('apps/mobile-app/app/portal/areas/[category].tsx')).toContain(
      'const mayApprove = isAccountOwner(actor);',
    );
    expect(source('apps/mobile-app/app/portal/index.tsx')).toContain(
      'const mayApprove = isAccountOwner(actor);',
    );
  });
});
