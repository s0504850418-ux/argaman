import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { NAV_CATEGORY_KEYS, navCategory } from '@argaman/client-core';
import type { NavCategoryKey } from '@argaman/client-core';

import {
  PORTAL_NAV_ITEMS,
  portalCategoryHref,
  portalNavigationFor,
} from '../../apps/admin-web/src/lib/portal-navigation.ts';

/**
 * The customer portal's menu, under the seven categories (owner instruction,
 * 2026-09-27, evening).
 *
 * Before the change the menu was one flat list, and a site employee was shown
 * everything but the owner-only screens — the spend, the plan, the approvals
 * and the colleague list. The change organises; it must not show a site
 * employee anything more, nor the account owner anything less. The table
 * below is the list as it stood, written out rather than derived.
 */

const BEFORE: Readonly<Record<string, { label: string; ownerOnly: boolean }>> = {
  '/portal': { label: 'ראשי', ownerOnly: false },
  '/portal/tickets': { label: 'התקלות שלי', ownerOnly: false },
  '/portal/visits': { label: 'ביקורים', ownerOnly: false },
  '/portal/sos': { label: 'קריאות חירום', ownerOnly: false },
  // Renamed and made a standalone main item in the fix run of 2026-10-01
  // (finding 5).
  '/portal/notifications': { label: 'התראות', ownerOnly: false },
  '/portal/approvals': { label: 'אישורי תוספת זמן', ownerOnly: true },
  '/portal/finance': { label: 'חיובים ויתרה', ownerOnly: true },
  '/portal/plan': { label: 'המסלול שלי', ownerOnly: true },
  '/portal/team': { label: 'משתמשים והרשאות', ownerOnly: true },
};

const OWNER_BEFORE = [
  '/portal',
  '/portal/tickets',
  '/portal/visits',
  '/portal/sos',
  '/portal/notifications',
  '/portal/approvals',
  '/portal/finance',
  '/portal/plan',
  '/portal/team',
];

const SITE_EMPLOYEE_BEFORE = [
  '/portal',
  '/portal/tickets',
  '/portal/visits',
  '/portal/sos',
  '/portal/notifications',
];

/** The owner's categories and what goes under each, in order. */
const CATEGORY_ITEMS: Readonly<Partial<Record<NavCategoryKey, readonly string[]>>> = {
  home: ['/portal'],
  notifications: ['/portal/notifications'],
  work: ['/portal/tickets', '/portal/visits', '/portal/sos', '/portal/approvals'],
  finance: ['/portal/finance', '/portal/plan'],
  team: ['/portal/team'],
};

const sorted = (values: Iterable<string>) => [...values].sort();

const hrefsFor = (owner: boolean) =>
  portalNavigationFor(owner).flatMap((group) => group.items.map((item) => item.href));

describe('the portal menu under the seven categories', () => {
  it('offers the account owner the nine screens it offered before', () => {
    expect(sorted(hrefsFor(true))).toEqual(sorted(OWNER_BEFORE));
    expect(new Set(hrefsFor(true)).size).toBe(hrefsFor(true).length);
  });

  it('offers a site employee the five it offered before, and no owner-only screen', () => {
    expect(sorted(hrefsFor(false))).toEqual(sorted(SITE_EMPLOYEE_BEFORE));
  });

  it('keeps every item, its name and whether it is the owner’s alone', () => {
    expect(sorted(PORTAL_NAV_ITEMS.map((item) => item.href))).toEqual(sorted(Object.keys(BEFORE)));
    for (const item of PORTAL_NAV_ITEMS) {
      const before = BEFORE[item.href]!;
      expect(item.label, item.href).toBe(before.label);
      expect(item.ownerOnly === true, item.href).toBe(before.ownerOnly);
      expect(item.description.trim(), item.href).not.toBe('');
    }
  });

  it('puts each item under the category the owner named, in order', () => {
    const groups = portalNavigationFor(true);
    expect(groups.map((group) => group.key)).toEqual(Object.keys(CATEGORY_ITEMS));
    for (const group of groups) {
      expect(
        group.items.map((item) => item.href),
        group.key,
      ).toEqual(CATEGORY_ITEMS[group.key]);
      for (const item of group.items) expect(item.category, item.href).toBe(group.key);
    }
  });

  it('keeps the shared order and shows no empty heading, for either kind of user', () => {
    for (const owner of [true, false]) {
      const groups = portalNavigationFor(owner);
      const keys = groups.map((group) => group.key);
      expect(keys).toEqual(NAV_CATEGORY_KEYS.filter((key) => keys.includes(key)));
      for (const group of groups) {
        expect(group.items.length, group.key).toBeGreaterThan(0);
        expect(group.title).toBe(navCategory(group.key).label);
      }
    }
    // A site employee has nothing under money or colleagues, so no such heading.
    expect(portalNavigationFor(false).map((group) => group.key)).toEqual([
      'home',
      'notifications',
      'work',
    ]);
  });

  it('leads home to the portal and every other heading to its hub', () => {
    for (const owner of [true, false]) {
      for (const group of portalNavigationFor(owner)) {
        expect(group.href, group.key).toBe(
          group.key === 'home'
            ? '/portal'
            : group.key === 'notifications'
              ? '/portal/notifications'
              : `/portal/areas/${group.key}`,
        );
        expect(portalCategoryHref(group.key)).toBe(group.href);
      }
    }
  });
});

/** Resolved against the app directory as Next routes it; see admin-navigation.test.ts. */

const APP_DIR = fileURLToPath(new URL('../../apps/admin-web/src/app/', import.meta.url));

function pageFileFor(href: string): string | null {
  let directory = APP_DIR;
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

const HUB = 'portal/areas/[category]/page.tsx';

describe('every portal heading and item', () => {
  it('maps to a page file', () => {
    expect(pageFileFor('/portal/areas/work')).toBe(HUB);
    expect(pageFileFor('/portal')).toBe('portal/page.tsx');

    for (const owner of [true, false]) {
      for (const group of portalNavigationFor(owner)) {
        const heading = pageFileFor(group.href);
        expect(heading, group.href).not.toBeNull();
        if (group.key !== 'home' && group.key !== 'notifications') {
          expect(heading, group.href).toBe(HUB);
        }

        for (const item of group.items) {
          const page = pageFileFor(item.href);
          expect(page, item.href).not.toBeNull();
          expect(page, item.href).not.toContain('[');
        }
      }
    }
  });

  it('is a link in the menu, and the hub lists what the menu gives the same person', () => {
    const menu = readFileSync(
      fileURLToPath(new URL('../../apps/admin-web/src/components/portal-nav.tsx', import.meta.url)),
      'utf8',
    );
    expect(menu).toContain('portalNavigationFor(owner)');
    expect(menu).toContain('href={group.href}');
    expect(menu).toContain('group.items.map(');

    const hub = readFileSync(path.join(APP_DIR, HUB), 'utf8');
    expect(hub).toContain('portalNavigationFor(isAccountOwner(await currentActor()))');
    expect(hub).toContain("redirect('/portal')");
    expect(hub).toContain('notFound()');
  });
});
