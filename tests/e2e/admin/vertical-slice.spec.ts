import { expect, test } from '@playwright/test';

import { signIn } from './support/sign-in';

/**
 * The core vertical slice, through the browser.
 *
 * `PRE_IMPLEMENTATION_CHECKLIST.md` section 9 is explicit that end-to-end
 * coverage is the vertical slices only, not exhaustive UI coverage — anything
 * wider is maintenance a solo-maintained system cannot carry. So this file
 * follows one ticket the whole way and asserts the things that only a browser
 * can prove: that the pages render, that a server action reaches the API, and
 * that a refusal arrives as words rather than as a blank screen.
 *
 * Everything about *whether* an action is allowed is proven far more cheaply in
 * the permission and integration suites, against a real database. Repeating it
 * here would be slow, duplicated and the first thing to rot.
 */

test.describe('the office works a ticket', () => {
  test('signs in and reaches the day', async ({ page }) => {
    await signIn(page, 'office');

    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.getByRole('heading', { name: 'לוח בקרה' })).toBeVisible();
  });

  test('opens a ticket on behalf of a customer, and finds it on the list', async ({ page }) => {
    await signIn(page, 'office');

    await page.goto('/tickets');
    await expect(page.getByRole('heading', { name: 'תקלות' })).toBeVisible();
    // Round 2c principle 10: creation lives on the site card, so the list has
    // no trigger any more — the step itself stays a URL the card links to.
    await page.goto('/tickets?new=1');

    const title = `בדיקה אוטומטית ${String(Date.now())}`;
    // Scoped to the form: the filter panel's site select is also labelled
    // "סניף" and sits in the DOM inside the closed <details>.
    const form = page.locator('form').filter({
      has: page.getByRole('button', { name: 'פתיחת תקלה' }),
    });
    await form.getByLabel('נושא התקלה').fill(title);
    // The site is a demonstration site — option values are site ids, and the
    // demonstration month's sites all carry the fixed prefix de000002-
    // (supabase/migrations/20260927300100) — so the inherit trigger marks the
    // ticket is_demo and the "הצג נתוני הדגמה" switch hides it from real work
    // (round 2b item 10ז). Staging seeds seven such sites; none in the list
    // means the seed or the office account's demo switch is broken, and that
    // deserves a loud failure rather than a ticket on a real customer.
    // Since the fix run of 2026-10-01 (finding 15) the WHERE is two stages:
    // "לקוח (עסק)" first, and the branch only for a multi-branch business —
    // a single-branch business rides a hidden site_id__<customerId> field.
    const customerSelect = form.getByLabel('לקוח (עסק)');
    await expect(customerSelect).toBeVisible();
    const demoOptions = form.locator(
      'select[name^="site_id__"] option[value^="de000002-"], input[name^="site_id__"][value^="de000002-"]',
    );
    expect(
      await demoOptions.count(),
      'no demonstration site (id prefix de000002-) offered by the form',
    ).toBeGreaterThan(0);
    const demoHolder = demoOptions.first();
    const demoSiteId = await demoHolder.getAttribute('value');
    const holderName = await demoHolder.evaluate(
      (el) => (el.closest('select') ?? el).getAttribute('name') ?? '',
    );
    const demoCustomerId = holderName.replace('site_id__', '');
    await customerSelect.selectOption(demoCustomerId);
    // The branch select appears (CSS alone) only when the business has more
    // than one branch; a hidden single-branch field needs no second pick.
    const branchSelect = form.locator(`select[name="site_id__${demoCustomerId}"]`);
    if ((await branchSelect.count()) > 0) await branchSelect.selectOption(demoSiteId!);
    await form.getByRole('button', { name: 'פתיחת תקלה' }).click();

    // A server action redirects back to the list on success. The list is a
    // grouped single rendering now (round 2c principle 1), open tickets
    // first, so the fresh ticket is on the first page.
    await expect(page.getByText('התקלה נפתחה.')).toBeVisible();
    await expect(page.locator('main').getByText(title)).toBeVisible();
  });

  test('assigns a technician to a visit', async ({ page }) => {
    await signIn(page, 'office');

    await page.goto('/scheduling');
    // The day board links each visit by its hour; the row is the only link
    // into /scheduling/.
    await page.locator('main a[href^="/scheduling/"]').first().click();

    await expect(page.getByRole('heading', { name: /העבודה בביקור/ })).toBeVisible();
    // Round 2c: the assignment form sits behind its navigation row.
    await page.getByRole('link', { name: /שיבוץ טכנאים/ }).click();
    // A checkbox per technician; the list is sent whole.
    await page.getByRole('checkbox').first().check();
    await page.getByRole('button', { name: 'שיבוץ' }).click();

    await expect(page.getByText('הפעולה בוצעה.')).toBeVisible();
  });

  test('shows a business refusal in words, not as a failure', async ({ page }) => {
    /*
     * The one browser-specific risk worth a test of its own.
     *
     * The Admin interface has no client components: a write is a form post to
     * a server action, and a refusal comes back as a redirect carrying the
     * API's frozen error code, which the screen turns into a sentence. If that
     * translation breaks, the office sees an empty page and a request that
     * appeared to succeed. Nothing below the browser can catch it.
     */
    await signIn(page, 'office');

    // The office may open and cancel a ticket but may not move its status:
    // `tickets (U status)` belongs to management and the technicians. The
    // form is still offered — role gating is courtesy, not enforcement — so
    // the refusal comes from the API, through the redirect, as a sentence.
    await page.goto('/tickets');
    await page.locator('main a[href^="/tickets/"]').first().click();

    // Round 2c: the status form sits behind its navigation row.
    await page.getByRole('link', { name: /שינוי סטטוס/ }).click();
    await page.getByLabel('סטטוס חדש').selectOption('in_progress');
    await page.getByRole('button', { name: 'שמירת המצב' }).click();

    await expect(page.getByText('אין לך הרשאה לבצע פעולה זו.')).toBeVisible();
  });
});

test.describe('what the interface refuses to show', () => {
  test('keeps a technician out of the office interface', async ({ page }) => {
    await signIn(page, 'technician');

    await page.goto('/finance');

    // Round 2c hard lock (DECISIONS.md section 19): an app-only role is
    // redirected from every admin path to the one page that explains where
    // the work happens — not merely refused by the API.
    await expect(page).toHaveURL(/\/in-the-app/);
    await expect(page.getByRole('heading', { name: 'העבודה מתבצעת באפליקציה' })).toBeVisible();
  });

  test('sends a customer identity to its own portal', async ({ page }) => {
    await signIn(page, 'customer');

    await page.goto('/dashboard');

    // The staff shell does not explain itself to a customer; it sends them
    // to their own portal (DECISIONS.md section 19).
    await expect(page).toHaveURL(/\/portal/);
  });
});
