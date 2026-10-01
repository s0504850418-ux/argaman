import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import { signIn } from './support/sign-in';

/**
 * Invitations, through the screens, to a mailbox somebody can open.
 *
 * `docs/STAGING_RUNBOOK.md` step 8 creates one test account per role through
 * the real invitation flow, because an invitation that only the endpoint has
 * seen proves nothing about the e-mail, the link, or the page it lands on.
 * This spec sends the six invitations from the two screens that send them —
 * `/employees` and `/customer-users` — to plus-addresses of one mailbox the
 * owner controls, so every message lands in one inbox and the owner (or a
 * script the owner runs) can follow each link to `/auth/set-password`.
 *
 * Safe to run on every deploy: inviting an address that already has an
 * account of the same kind is answered with `already_existed` and sends
 * nothing (`packages/server-core/src/routes/identity.ts`).
 *
 * The mailbox is not a secret. It is set by `E2E_INVITE_MAILBOX` so the
 * repository names nobody's address; with the variable unset the spec skips
 * rather than inventing one.
 *
 * Fixed 2026-09-27 (evening, owner instruction): the customer-user invite
 * used to pick "whichever customer sorts first" in the select, which broke
 * every deploy from 2026-09-25 onward — a new customer, "א א משרדים בעמ",
 * started sorting ahead of "מאפיית הבוקר", the customer the owner-mailbox
 * test accounts (`+argaman-primary-account-owner`, `+argaman-site-employee`)
 * actually belong to, so the invite answered `CONFLICT` ("already belongs to
 * another customer") — correctly, just not what the spec meant to prove. The
 * fix names the customer explicitly rather than trusting sort order.
 */

const MAILBOX = process.env['E2E_INVITE_MAILBOX'] ?? '';

/** The customer the owner-mailbox test accounts belong to (see above). */
const TEST_CUSTOMER_NAME = 'מאפיית הבוקר';

function plusAddress(tag: string): string {
  const [local, domain] = MAILBOX.split('@');
  return `${local ?? ''}+argaman-${tag}@${domain ?? ''}`;
}

const EMPLOYEE_ROLES = [
  { role: 'technician', label: 'טכנאי' },
  { role: 'senior_technician', label: 'טכנאי בכיר' },
  { role: 'office_staff', label: 'משרד' },
  { role: 'owner_admin', label: 'הנהלה' },
] as const;

const CUSTOMER_ROLES = [
  { role: 'primary_account_owner', label: 'בעל חשבון' },
  { role: 'site_employee', label: 'עובד בסניף' },
] as const;

/**
 * The invite form, found by its own submit button. The two screens no longer
 * share the wording: round 2b's initial-password work rebuilt the employee
 * form and its submit is now "הוספת העובד", while the customer-user form
 * still says "שליחת הזמנה" — so the caller names the button it expects.
 */
function inviteForm(page: Page, submit: string) {
  return page.locator('form').filter({ has: page.getByRole('button', { name: submit }) });
}

async function expectAccepted(page: Page): Promise<void> {
  // A server action redirects back to the same screen with `done=1` on
  // success and `error=<code>` on a refusal.
  await expect(page).toHaveURL(/done=1/);
  await expect(page.locator('main')).not.toContainText('הפעולה נכשלה');
}

test.describe('invitations', () => {
  test.skip(MAILBOX === '', 'E2E_INVITE_MAILBOX is not set; see the header comment.');

  test('the owner invites one employee per role', async ({ page }) => {
    await signIn(page, 'owner');

    for (const entry of EMPLOYEE_ROLES) {
      await page.goto('/employees');
      // The invitation opens from the button at the top of the list (7ה).
      await page.getByRole('link', { name: 'הוספת עובד' }).click();
      const form = inviteForm(page, 'הוספת העובד');
      await form.getByLabel('שם מלא').fill(`בדיקה ${entry.label}`);
      // The "דרך ההצטרפות" choice (round 2b) defaults to "הזמנה במייל", which
      // keeps the e-mail field visible — but that radio's wrapped label also
      // says "נשלח קישור לכתובת הדוא״ל...", so `getByLabel('דוא״ל')` now
      // resolves the radio as well as the field. The `name` attribute is the
      // form contract the server action reads, so it is the stable handle.
      await form.locator('input[name="email"]').fill(plusAddress(entry.role.replace('_', '-')));
      await form.getByLabel('תפקיד').selectOption(entry.role);
      await form.getByRole('button', { name: 'הוספת העובד' }).click();
      await expectAccepted(page);
    }
  });

  test('the owner invites one customer user per role', async ({ page }) => {
    await signIn(page, 'owner');

    for (const entry of CUSTOMER_ROLES) {
      // Finding 21 (fix run 2026-10-01): the first screen is the businesses
      // alone, so the business row is unambiguous with no search — searching
      // here raced its own GET navigation against the row click, and the
      // search's results page could win after the click and strand the test
      // where no invite button lives. The search behaviour itself is pinned
      // in the unit suite; this flow only needs the business opened.
      const customerName = TEST_CUSTOMER_NAME;
      await page.goto('/customer-users');
      await page
        .getByRole('link', { name: new RegExp(escapeRegExp(customerName)) })
        .first()
        .click();
      // Landed on the business's own screen, with the invitation beside it.
      await expect(
        page.getByRole('heading', { name: new RegExp(escapeRegExp(customerName)) }),
      ).toBeVisible();
      await page.getByRole('link', { name: 'הזמנת משתמש לקוח' }).click();
      const form = inviteForm(page, 'שליחת הזמנה');

      await form.getByLabel('שם מלא').fill(`בדיקה ${entry.label}`);
      await form.getByLabel('דוא״ל').fill(plusAddress(entry.role.replace(/_/g, '-')));
      await form.getByLabel('תפקיד').selectOption(entry.role);

      if (entry.role === 'site_employee') {
        // A site employee reaches only the sites ticked here; the form now
        // lists only the chosen business's own sites, by branch name.
        await form.getByRole('checkbox').first().check();
      }

      await form.getByRole('button', { name: 'שליחת הזמנה' }).click();
      await expectAccepted(page);
    }
  });
});

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
