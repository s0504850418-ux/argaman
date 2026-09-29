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
    await expect(page.getByRole('heading', { name: 'קריאות' })).toBeVisible();
    // The form opens from the button at the top of the list (owner instruction, part F).
    await page.getByRole('link', { name: 'פתיחת קריאה' }).click();

    const title = `בדיקה אוטומטית ${String(Date.now())}`;
    await page.getByLabel('נושא הקריאה').fill(title);
    // Exact, because the list's own filter is labelled "סינון לפי סניף".
    //
    // The site is a demonstration site — option values are site ids, and the
    // demonstration month's sites all carry the fixed prefix de000002-
    // (supabase/migrations/20260927300100) — so the inherit trigger marks the
    // ticket is_demo and the "הצג נתוני הדגמה" switch hides it from real work
    // (round 2b item 10ז). Staging seeds seven such sites; none in the list
    // means the seed or the office account's demo switch is broken, and that
    // deserves a loud failure rather than a ticket on a real customer.
    const siteSelect = page.getByLabel('סניף', { exact: true });
    await expect(siteSelect).toBeVisible();
    const demoOptions = siteSelect.locator('option[value^="de000002-"]');
    expect(
      await demoOptions.count(),
      'no demonstration site (id prefix de000002-) offered by the form',
    ).toBeGreaterThan(0);
    const demoSiteId = await demoOptions.first().getAttribute('value');
    await siteSelect.selectOption(demoSiteId!);
    await page.getByRole('button', { name: 'פתיחת קריאה' }).click();

    // A server action redirects back to the list on success, newest first.
    // The list is rendered twice — stacked rows for a phone and a table for
    // a desk — with one hidden by CSS, so the visible one is asked for.
    await expect(page.getByText('הקריאה נפתחה.')).toBeVisible();
    await expect(page.locator('main table').getByText(title)).toBeVisible();
  });

  test('assigns a technician to a visit', async ({ page }) => {
    await signIn(page, 'office');

    await page.goto('/scheduling');
    // The list links each visit by its site name; other columns link elsewhere.
    await page.locator('main table a[href^="/scheduling/"]').first().click();

    await expect(page.getByRole('heading', { name: /העבודה בביקור/ })).toBeVisible();
    // The assignment form is a checkbox per technician; the list is sent whole.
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
    await page.locator('main table a').first().click();

    await page.getByLabel('סטטוס חדש').selectOption('in_progress');
    await page.getByRole('button', { name: 'שמירת המצב' }).click();

    await expect(page.getByText('אין לך הרשאה לבצע פעולה זו.')).toBeVisible();
  });
});

test.describe('what the interface refuses to show', () => {
  test('keeps a technician out of the office interface', async ({ page }) => {
    await signIn(page, 'technician');

    await page.goto('/finance');

    // Role gating in the interface is courtesy; the API refuses it too. What
    // matters here is that the courtesy is an explanation rather than a crash.
    await expect(page.getByText(/פתוחים להנהלה בלבד/)).toBeVisible();
  });

  test('sends a customer identity to its own portal', async ({ page }) => {
    await signIn(page, 'customer');

    await page.goto('/dashboard');

    // The staff shell does not explain itself to a customer; it sends them
    // to their own portal (DECISIONS.md section 19).
    await expect(page).toHaveURL(/\/portal/);
  });
});
