import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * The round-2c screen language, held across EVERY screen of every role and
 * both surfaces — the whole-app extension of the five-screen contract in
 * tests/unit/entity-screen-template.test.ts.
 *
 * What round 2c removed does not come back:
 *
 *  - the always-open form card and the open rows of selection chips on the
 *    phone (staff-ui's FormCard / Picker / FilterRow) — a short action is an
 *    ActionRow into a BottomSheet, a choice is a ClosedSelect, a list's
 *    filters live behind the one FilterButton;
 *  - an ActionRow that cannot say what it costs — every one, on every
 *    screen, carries a literal explanation sentence;
 *  - open filter-tab rows on the web beyond the sanctioned view tabs and
 *    quick pairs ("פתוחות / הכול"), which are pinned by file and by count.
 */

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry.startsWith('.')) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      yield* walk(full);
      continue;
    }
    if (entry.endsWith('.tsx')) yield full;
  }
}

function relative(file: string): string {
  return file.slice(repoRoot.length).replaceAll('\\', '/').replace(/^\//, '');
}

describe('the phone: no screen returns to the old style', () => {
  const BANNED = ['FormCard', 'Picker', 'FilterRow'];

  it('imports neither FormCard, Picker nor FilterRow from staff-ui, on any surface', () => {
    const offences: string[] = [];
    for (const file of walk(join(repoRoot, 'apps/mobile-app/app'))) {
      const text = readFileSync(file, 'utf8');
      for (const match of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*'[^']*staff-ui'/g)) {
        const names = (match[1] ?? '').split(',').map((name) => name.trim().split(/\s/)[0]);
        const hit = BANNED.filter((name) => names.includes(name));
        if (hit.length > 0) offences.push(`${relative(file)} imports ${hit.join(', ')}`);
      }
    }
    expect(offences, offences.join('\n')).toEqual([]);
  });

  it('gives every ActionRow, everywhere, a literal explanation sentence', () => {
    const offences: string[] = [];
    let total = 0;
    for (const file of walk(join(repoRoot, 'apps/mobile-app/app'))) {
      const text = readFileSync(file, 'utf8');
      let from = text.indexOf('<ActionRow');
      while (from !== -1) {
        const end = text.indexOf('/>', from);
        const tag = text.slice(from, end === -1 ? text.length : end);
        total += 1;
        if (!/explanation="[^"]+"/.test(tag)) {
          const line = text.slice(0, from).split('\n').length;
          offences.push(`${relative(file)}:${String(line)}`);
        }
        from = text.indexOf('<ActionRow', from + 1);
      }
    }
    // The walker really read the screens; an empty scan would pass by accident.
    expect(total).toBeGreaterThan(80);
    expect(offences, `ActionRow without a literal explanation:\n${offences.join('\n')}`).toEqual(
      [],
    );
  });
});

describe('the web: filter tabs only where the round sanctioned them', () => {
  /**
   * Each entry: the page, how many <FilterTabs it may render, and why.
   * A page not listed here renders none — its filters live in the one
   * FilterPanel and its search in the one SearchForm.
   */
  const SANCTIONED: Readonly<Record<string, number>> = {
    // View tabs (לקוחות / סניפים / בארכיון) plus the site-status views.
    'apps/admin-web/src/app/(app)/customers/page.tsx': 3,
    // The operations dashboard's quick pair "היום / החודש" (round 2d).
    'apps/admin-web/src/app/(app)/dashboard/page.tsx': 1,
    // The quick pair "פתוחות / הכול".
    'apps/admin-web/src/app/(app)/sos/page.tsx': 1,
    // The quick pair "ממתינות / הכול".
    'apps/admin-web/src/app/(app)/approvals/page.tsx': 1,
    // The quick pair "ממתינות / הכול" (restored by the owner, round 2d).
    'apps/admin-web/src/app/(app)/quotes/page.tsx': 1,
    // The quick pair "הכל / שלא נקראו" plus the older/newer paging links.
    'apps/admin-web/src/app/(app)/notifications/page.tsx': 2,
    // Three reason views over a closed vocabulary.
    'apps/admin-web/src/app/(app)/notification-sink/page.tsx': 1,
    // Item views: הכול / כלולים / לא כלולים.
    'apps/admin-web/src/app/(app)/maintenance-catalog/page.tsx': 1,
    // Portal quick pairs and paging.
    'apps/admin-web/src/app/portal/tickets/page.tsx': 1,
    'apps/admin-web/src/app/portal/finance/[siteId]/page.tsx': 1,
    'apps/admin-web/src/app/portal/notifications/page.tsx': 1,
    'apps/admin-web/src/app/portal/documents/page.tsx': 1,
  };

  it('renders <FilterTabs only on the sanctioned pages, at the sanctioned count', () => {
    const seen: Record<string, number> = {};
    for (const file of walk(join(repoRoot, 'apps/admin-web/src/app'))) {
      if (!file.endsWith('page.tsx')) continue;
      const text = readFileSync(file, 'utf8');
      const count = text.split('<FilterTabs').length - 1;
      if (count > 0) seen[relative(file)] = count;
    }
    expect(seen).toEqual(SANCTIONED);
  });
});
