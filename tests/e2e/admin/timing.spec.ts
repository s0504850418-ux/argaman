import { test } from '@playwright/test';
import type { Page } from '@playwright/test';

import { signIn } from './support/sign-in';

/**
 * Screen timings, measured through a real browser against Staging.
 *
 * Not a gate: nothing here asserts a number, because a budget asserted from a
 * CI runner measures the runner (`docs/PERFORMANCE.md` §1). It records, for
 * the screens the office and the owner open most, two moments per load:
 *
 *   * **appears** — first contentful paint, when something is on screen;
 *   * **clickable** — the load event, when the page is complete and every
 *     link on it works.
 *
 * Each screen is loaded twice, cold then warm, because the first load of a
 * screen pays for what the second does not. The table is printed to the run
 * log and attached to the report, so a deploy's numbers can be read next to
 * the previous deploy's without either being a pass or a fail.
 *
 * The same file runs from a laptop in Israel with `E2E_BASE_URL` and the
 * account variables set; that is the measurement the owner sees, and the CI
 * one is the measurement nobody's laptop affects.
 */

interface Sample {
  ttfb: number;
  appears: number | null;
  clickable: number;
  wall: number;
}

async function loadAndMeasure(page: Page, url: string): Promise<Sample> {
  const started = Date.now();
  await page.goto(url, { waitUntil: 'load' });
  const wall = Date.now() - started;

  const timing = await page.evaluate(() => {
    const [navigation] = performance.getEntriesByType(
      'navigation',
    ) as PerformanceNavigationTiming[];
    const paint = performance.getEntriesByName('first-contentful-paint')[0];
    return {
      ttfb: navigation ? navigation.responseStart : 0,
      appears: paint ? paint.startTime : null,
      clickable: navigation ? navigation.loadEventEnd : 0,
    };
  });

  return { ...timing, wall };
}

function ms(value: number | null): string {
  return value === null ? '—' : `${String(Math.round(value))} ms`;
}

/**
 * Files the table in `staging_e2e.reports` through the Management API, so it
 * can be read from the Staging database without opening the run log. Best
 * effort: a failure to file is printed and never fails the run. The body is
 * dollar-quoted with a random tag, so it needs no escaping.
 */
async function fileReport(kind: string, body: string): Promise<void> {
  const token = process.env['SUPABASE_ACCESS_TOKEN'];
  const ref = process.env['SUPABASE_STAGING_PROJECT_REF'];
  if (!token || !ref) return;
  const release = process.env['GITHUB_SHA'] ?? null;
  const tag = `$r${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}$`;
  const quoted = (value: string) => `${tag}${value}${tag}`;
  // Through a security-definer function: the Management API's SQL runs as the
  // read-only role, which may execute it and may not insert directly.
  const sql = `select staging_e2e.file_report(${quoted(kind)}, ${release ? quoted(release) : 'null'}, ${quoted(body)})`;
  try {
    const response = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: sql, read_only: false }),
    });
    console.log(
      response.ok ? 'report filed in staging_e2e.reports' : `filing answered ${String(response.status)}`,
    );
  } catch (error) {
    console.log(`filing the report failed: ${String(error).slice(0, 120)}`);
  }
}

async function firstLinkHref(page: Page, listUrl: string, prefix: string): Promise<string | null> {
  await page.goto(listUrl, { waitUntil: 'load' });
  const href = await page
    .locator(`main a[href^="${prefix}"]`)
    .first()
    .getAttribute('href')
    .catch(() => null);
  return href;
}

test.describe('screen timings', () => {
  test('owner: sign-in and the main screens, cold and warm', async ({ page }) => {
    test.setTimeout(240_000);

    const rows: string[] = [];

    // Sign-in: from pressing the button to the landing page being complete.
    await page.goto('/login', { waitUntil: 'load' });
    const loginPage = await loadAndMeasure(page, '/login');
    rows.push(`| /login (לא מחובר) | ${ms(loginPage.appears)} | ${ms(loginPage.clickable)} | — | — |`);

    const signInStarted = Date.now();
    await signIn(page, 'owner');
    await page.waitForLoadState('load');
    const signInWall = Date.now() - signInStarted;
    rows.push(`| כניסה → מסך ראשון | — | ${ms(signInWall)} | — | — |`);

    // Detail pages need a real id; the first row of each list supplies one.
    const ticket = await firstLinkHref(page, '/tickets', '/tickets/');
    const visit = await firstLinkHref(page, '/scheduling', '/scheduling/');
    const site = await firstLinkHref(page, '/customers', '/customers/');

    const screens: { label: string; url: string | null }[] = [
      { label: 'לוח בקרה', url: '/dashboard' },
      { label: 'רשימת קריאות', url: '/tickets' },
      { label: 'פרטי קריאה', url: ticket },
      { label: 'לוח ביקורים', url: '/scheduling' },
      { label: 'ביקור', url: visit },
      { label: 'לקוחות ואתרים', url: '/customers' },
      { label: 'כרטיס אתר', url: site },
      { label: 'CRM', url: '/crm' },
      { label: 'לידים', url: '/crm/leads' },
      { label: 'דשבורד כספים', url: '/finance' },
      { label: 'התראות', url: '/notifications' },
    ];

    for (const screen of screens) {
      if (screen.url === null) {
        rows.push(`| ${screen.label} | (אין רשומה) | | | |`);
        continue;
      }
      // A screen that fails to load is one row, not the end of the table.
      try {
        const cold = await loadAndMeasure(page, screen.url);
        const warm = await loadAndMeasure(page, screen.url);
        rows.push(
          `| ${screen.label} | ${ms(cold.appears)} | ${ms(cold.clickable)} | ${ms(warm.appears)} | ${ms(warm.clickable)} |`,
        );
      } catch (error) {
        rows.push(`| ${screen.label} | (שגיאה: ${String(error).split('\n')[0]?.slice(0, 80) ?? ''}) | | | |`);
      }
    }

    const table = [
      '| מסך | מופיע (קר) | לחיץ (קר) | מופיע (חם) | לחיץ (חם) |',
      '|---|---|---|---|---|',
      ...rows,
    ].join('\n');

    // The run log is where a person reads it; the attachment is where the
    // report keeps it.
    console.log(`\nSCREEN TIMINGS (${process.env['E2E_BASE_URL'] ?? ''})\n${table}\n`);
    await test.info().attach('screen-timings.md', { body: table, contentType: 'text/markdown' });
    await fileReport('screen-timings', table);
  });
});
