import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';

/**
 * Signing in as one of the Staging accounts.
 *
 * The credentials come from the environment and are never defaulted. A test
 * suite with a fallback password is a test suite that will eventually be run
 * against something it should not have reached, and
 * `PRE_IMPLEMENTATION_CHECKLIST.md` section 4 keeps every credential out of
 * this repository. Missing configuration fails loudly, naming the variable.
 *
 * These are Staging accounts on Staging data. Nothing here may ever be pointed
 * at Production: the suite writes tickets, assignments and payments.
 */

export type Persona = 'office' | 'owner' | 'technician' | 'customer';

const VARIABLES: Readonly<Record<Persona, { email: string; password: string }>> = {
  office: { email: 'E2E_OFFICE_EMAIL', password: 'E2E_OFFICE_PASSWORD' },
  owner: { email: 'E2E_OWNER_EMAIL', password: 'E2E_OWNER_PASSWORD' },
  technician: { email: 'E2E_TECHNICIAN_EMAIL', password: 'E2E_TECHNICIAN_PASSWORD' },
  customer: { email: 'E2E_CUSTOMER_EMAIL', password: 'E2E_CUSTOMER_PASSWORD' },
};

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(
      `${name} is not set. The end-to-end suite runs against Staging with Staging accounts; ` +
        'see tests/e2e/README.md. It has no default and must never be pointed at Production.',
    );
  }
  return value;
}

export async function signIn(page: Page, persona: Persona): Promise<void> {
  const names = VARIABLES[persona];

  await page.goto('/login');
  // By the input's `name` attribute — the form contract the server action
  // reads (`apps/admin-web/src/app/(auth)/login/page.tsx`) — not by label
  // text. `getByLabel` matches accessible names by substring, and since the
  // round 2a mojibake repair the show-password eye carries
  // aria-label="הצג סיסמה" (`apps/admin-web/src/components/ui.tsx`,
  // PasswordField), so `getByLabel('סיסמה')` resolves both the input and the
  // button and fails strict mode. The email locator is switched the same way
  // so the pair survives the next wording wave together.
  await page.locator('input[name="email"]').fill(required(names.email));
  await page.locator('input[name="password"]').fill(required(names.password));
  await page.getByRole('button', { name: 'כניסה' }).click();

  // The session is an httpOnly cookie set by the server; the token never
  // reaches the browser, so there is nothing to assert in storage. Landing on
  // a signed-in page is the assertion.
  await expect(page).not.toHaveURL(/\/login/);
}
