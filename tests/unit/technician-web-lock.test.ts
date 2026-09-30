import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { isAppOnlyRole, navigationFor } from '../../apps/admin-web/src/lib/navigation.ts';

/**
 * The technician's hard lock on the web (DECISIONS.md §19, round 2c item 10).
 *
 * Until round 2c the lock was soft: the menu offered a technician nothing but
 * `/in-the-app`, and the API refused whatever they asked for — but typing
 * `/tickets` into the address bar still rendered the office's screen around
 * those refusals. Now `app/(app)/layout.tsx` redirects an app-only employee
 * from every staff address to `/in-the-app`.
 *
 * Source checks, in the style of admin-navigation.test.ts: the harness does
 * not render Next layouts, and the rules are about which file holds what.
 */

const SRC = new URL('../../apps/admin-web/src/', import.meta.url);
const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, SRC)), 'utf8');

const hrefsFor = (role: Parameters<typeof navigationFor>[0]) =>
  navigationFor(role).flatMap((group) => group.items.map((item) => item.href));

describe('which roles are app-only', () => {
  it('a technician: their whole web navigation is /in-the-app', () => {
    expect(hrefsFor('technician')).toEqual(['/in-the-app']);
    expect(isAppOnlyRole('technician')).toBe(true);
  });

  it('nobody else: a senior technician keeps the web screens navigationFor gives them today', () => {
    // The lock mirrors navigationFor rather than naming roles, so a senior
    // technician — whose navigation offers the dashboard and the office
    // lists — must never be caught by it.
    expect(hrefsFor('senior_technician')).toContain('/dashboard');
    expect(isAppOnlyRole('senior_technician')).toBe(false);
    expect(isAppOnlyRole('office_staff')).toBe(false);
    expect(isAppOnlyRole('owner_admin')).toBe(false);
  });
});

describe('the staff layout', () => {
  const layout = read('app/(app)/layout.tsx');

  it('redirects an app-only employee from every other staff address', () => {
    expect(layout).toContain('isAppOnlyRole(employee.role)');
    expect(layout).toContain("redirect('/in-the-app')");
    // The path comes from the proxy's header, the same source the menu reads.
    expect(layout).toContain('currentPath()');
  });

  it('leaves /in-the-app itself alone, so the redirect terminates', () => {
    expect(layout).toContain("path !== '/in-the-app'");
    // The portal's gate sends an employee to /dashboard, which lands in this
    // layout and ends at /in-the-app: one hop each, no cycle back.
    expect(read('app/portal/layout.tsx')).toContain("redirect('/dashboard')");
  });
});

describe('the page the lock lands on', () => {
  it('exists, and is the page that says the work is in the app', () => {
    const page = fileURLToPath(new URL('app/(app)/in-the-app/page.tsx', SRC));
    expect(existsSync(page)).toBe(true);
    expect(readFileSync(page, 'utf8')).toContain('העבודה מתבצעת באפליקציה');
  });
});
