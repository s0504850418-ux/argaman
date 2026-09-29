import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * The screens, web and phone, after the release-gates round of 2026-09-27.
 *
 * Two mistakes are kept out of every screen by reading the source, as
 * `admin-shell.test.ts` does — the harness does not render Next pages or
 * React Native screens, and both rules are about what a file reads:
 *
 *   1. "In force" is never read off a null `valid_to`. The server sends each
 *      version's `status` (the one rule, valid_from <= today < valid_to), and
 *      the screens name it with `versionStatusLabel`. `valid_to === null ?
 *      'בתוקף כעת'` called October's plan current on 27.09.
 *   2. "חובות פתוחים" never shows the netted `receivables.outstanding_balance`,
 *      and a site's balance is always shown through `balanceDisplay`, so a
 *      credit reads "יתרת זכות" on the staff screens as on the portal.
 *
 * The helpers themselves are tested in client-core; the numbers against a
 * database in tests/integration/plan-version-rule.test.ts and
 * financial-dashboard.test.ts.
 */

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const read = (relative: string) => readFileSync(path.join(REPO_ROOT, relative), 'utf8');

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const full = path.join(directory, entry);
    if (entry === 'node_modules' || entry === '.next' || entry === '.expo') return [];
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(entry) ? [full] : [];
  });
}

const SCREENS = [
  ...sourceFiles(path.join(REPO_ROOT, 'apps', 'admin-web', 'src')),
  ...sourceFiles(path.join(REPO_ROOT, 'apps', 'mobile-app', 'app')),
  ...sourceFiles(path.join(REPO_ROOT, 'apps', 'mobile-app', 'src')),
];

describe('which version is in force', () => {
  it('is never decided on a screen from a null valid_to', () => {
    const offenders = SCREENS.filter((file) =>
      /valid_to\s*===\s*null\s*\?\s*'(היום|בתוקף כעת)'/.test(readFileSync(file, 'utf8')),
    ).map((file) => path.relative(REPO_ROOT, file));
    expect(offenders).toEqual([]);
  });

  const VERSION_SCREENS = [
    'apps/admin-web/src/app/(app)/customers/[siteId]/page.tsx',
    'apps/admin-web/src/app/(app)/plans/[siteId]/page.tsx',
    'apps/admin-web/src/app/portal/plan/[siteId]/page.tsx',
    'apps/admin-web/src/components/contract-terms-section.tsx',
    'apps/mobile-app/app/staff/customers/[siteId].tsx',
    'apps/mobile-app/app/staff/plans/[siteId].tsx',
    'apps/mobile-app/app/portal/plan/[siteId].tsx',
    'apps/mobile-app/src/components/catalog-work.tsx',
  ];

  for (const screen of VERSION_SCREENS) {
    it(`${screen}: names each version's status with the shared wording, and announces the next one`, () => {
      const source = read(screen);
      expect(source).toContain('versionStatusLabel(');
      expect(source).toContain('upcomingVersionLine(');
    });
  }

  it('lists as "previous" only the versions that have ended, on the portal', () => {
    for (const screen of [
      'apps/admin-web/src/app/portal/plan/[siteId]/page.tsx',
      'apps/mobile-app/app/portal/plan/[siteId].tsx',
    ]) {
      expect(read(screen)).toContain("version.status === 'ended'");
    }
  });
});

describe('a balance on a staff screen', () => {
  it('"חובות פתוחים" never shows the netted total', () => {
    const offenders = SCREENS.filter((file) =>
      readFileSync(file, 'utf8').includes('receivables.outstanding_balance'),
    ).map((file) => path.relative(REPO_ROOT, file));
    expect(offenders).toEqual([]);
  });

  const TOTAL_SCREENS = [
    'apps/admin-web/src/app/(app)/finance/page.tsx',
    'apps/admin-web/src/app/(app)/dashboard/page.tsx',
    'apps/mobile-app/app/staff/finance/index.tsx',
    // The phone's position tiles moved behind the home's "פירוט"
    // (DECISIONS.md §28, amended 2026-09-29) and render from this component;
    // the home face keeps the owed total as one of its four large numbers.
    'apps/mobile-app/src/components/owner-money.tsx',
  ];
  for (const screen of TOTAL_SCREENS) {
    it(`${screen}: shows what is owed and the credits apart`, () => {
      const source = read(screen);
      expect(source).toContain('receivables.owed_total');
      expect(source).toContain('receivables.credit_total');
    });
  }

  const BALANCE_SCREENS = [
    'apps/admin-web/src/app/(app)/finance/page.tsx',
    'apps/admin-web/src/app/(app)/finance/sites/[siteId]/page.tsx',
    'apps/admin-web/src/app/portal/finance/page.tsx',
    'apps/admin-web/src/app/portal/finance/[siteId]/page.tsx',
    'apps/mobile-app/app/staff/finance/index.tsx',
    'apps/mobile-app/app/staff/finance/sites/[siteId]/index.tsx',
    'apps/mobile-app/app/portal/finance/index.tsx',
    'apps/mobile-app/app/portal/finance/[siteId]/index.tsx',
  ];
  for (const screen of BALANCE_SCREENS) {
    it(`${screen}: shows a site's balance through balanceDisplay, as the portal does`, () => {
      expect(read(screen)).toContain('balanceDisplay(');
    });
  }
});
