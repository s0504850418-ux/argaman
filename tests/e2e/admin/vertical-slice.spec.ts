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
    // The dashboard's whole job: what is waiting right now.
    await expect(page.getByRole('heading', { name: /מה ממתין/ })).toBeVisible();
  });

  test('opens a ticket on behalf of a customer, and finds it on the list', async ({ page }) => {
    await signIn(page, 'office');

    await page.goto('/tickets');
    await expect(page.getByRole('heading', { name: 'קריאות' })).toBeVisible();

    const title = `בדיקה אוטומטית ${String(Date.now())}`;
    await page.getByLabel('נושא הקריאה').fill(title);
    await page.getByLabel('אתר').selectOption({ index: 1 });
    await page.getByRole('button', { name: 'פתיחת קריאה' }).click();

    // A server action redirects on success; the new ticket is on the list.
    await expect(page.getByText(title)).toBeVisible();
  });

  test('assigns a technician to a visit', async ({ page }) => {
    await signIn(page, 'office');

    await page.goto('/scheduling');
    await page.getByRole('link', { name: /ביקור/ }).first().click();

    await expect(page.getByRole('heading', { name: /ביקור/ })).toBeVisible();
    await page.getByLabel('טכנאי').selectOption({ index: 1 });
    await page.getByRole('button', { name: 'שיבוץ' }).click();

    await expect(page.getByText('השיבוץ נשמר.')).toBeVisible();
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

    await page.goto('/finance');
    await page.getByRole('link', { name: /חיובים/ }).first().click();
    await page.getByRole('link', { name: /לא שולם/ }).first().click();

    // Office staff may not record a payment; finance is owner_admin's alone.
    await expect(page.getByText(/רישום תשלום מתבצע על ידי ההנהלה/)).toBeVisible();
  });
});

test.describe('what the interface refuses to show', () => {
  test('keeps a technician out of the office interface', async ({ page }) => {
    await signIn(page, 'technician');

    await page.goto('/finance');

    // Role gating in the interface is courtesy; the API refuses it too. What
    // matters here is that the courtesy is an explanation rather than a crash.
    await expect(page.getByText(/אין לך הרשאה/)).toBeVisible();
  });

  test('tells a customer identity it is in the wrong place', async ({ page }) => {
    await signIn(page, 'customer');

    await page.goto('/dashboard');

    await expect(page.getByText(/אזור הלקוחות/)).toBeVisible();
  });
});
