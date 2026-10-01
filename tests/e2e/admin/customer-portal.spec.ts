import { expect, test } from '@playwright/test';

import { signIn } from './support/sign-in';

/**
 * The customer portal, through the browser.
 *
 * DECISIONS.md section 19: the web application serves customers under
 * `/portal`, and the shell chooses by the resolved actor rather than by
 * hostname. This file proves the two things only a browser can: that a
 * customer account lands in the portal and not in the staff screens, and that
 * the one vertical slice a customer performs most — opening a ticket — reaches
 * the API through a server action and comes back as a page.
 *
 * Whether a customer *may* open a ticket, and on which sites, is proven far
 * more cheaply in the permission and integration suites against a real
 * database. Repeating it here would be slow and the first thing to rot.
 */

test.describe('a customer uses the portal', () => {
  test('signs in and lands in the portal, not in the staff screens', async ({ page }) => {
    await signIn(page, 'customer');

    await expect(page).toHaveURL(/\/portal$/);
    await expect(page.getByRole('heading', { name: /שלום/ })).toBeVisible();

    // The staff shell refuses to be the customer's home: a direct visit is
    // sent straight back to the portal.
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/portal/);
  });

  test('opens a ticket and finds it on the list', async ({ page }) => {
    /*
     * This ticket lands on a real site, un-tagged (round 2b item 10ז): the
     * whole point of the test is the portal form reaching the API through a
     * server action, so creating it by direct API call would gut it, and the
     * customer's real site inherits no demonstration flag. Instead the deploy
     * job's report-filing step, which runs after Playwright and the smoke in
     * this same job, sweeps tickets titled 'בדיקה אוטומטית …' into
     * demonstration data with one direct UPDATE through the pooler
     * (scripts/file-staging-reports.mjs).
     */
    await signIn(page, 'customer');

    await page.goto('/portal/tickets/new');
    await expect(page.getByRole('heading', { name: 'פתיחת תקלה' })).toBeVisible();

    const title = `בדיקה אוטומטית ${String(Date.now())}`;

    // A customer with one site sees it named rather than offered; with several,
    // a select. The suite runs against whichever the Staging account has.
    //
    // By the select's `name` attribute, not `getByLabel('סניף')`: the "מתי"
    // radio (`ticket-when-field.tsx`) wraps its description in its label, and
    // "התקלה מצטרפת לביקור הבא של הסניף." contains "סניף", so the label text
    // matches the radio too — and for a single-site account it matches *only*
    // the radio, which `selectOption` cannot drive. The single-site form
    // carries site_id as a hidden `<input>`, so `select[name=...]` still
    // counts zero there and the branch below stays correct.
    const site = page.locator('select[name="site_id"]');
    if ((await site.count()) > 0) await site.selectOption({ index: 0 });

    await page.getByLabel('נושא התקלה').fill(title);
    await page.getByRole('button', { name: 'פתיחת התקלה' }).click();

    // The server action redirects to the new ticket; the title is the heading.
    await expect(page).toHaveURL(/\/portal\/tickets\/[0-9a-f-]+$/);
    await expect(page.getByRole('heading', { name: title })).toBeVisible();

    await page.goto('/portal/tickets');
    // The form's default "מתי" joins the defect to the branch's next visit,
    // so on a branch with one scheduled it folds under a closed "ביקור
    // קרוב" row (finding 10) — and a closed fold's content is out of the
    // accessibility tree entirely. Open every fold first; the defect is its
    // own link inside, exactly as the owner asked. A defect with no visit
    // is a plain link and the opening is a no-op.
    await page
      .locator('details > summary')
      .evaluateAll((summaries) =>
        summaries.forEach((summary) => summary.parentElement?.setAttribute('open', '')),
      );
    await expect(page.getByRole('link', { name: title })).toBeVisible();
  });
});
