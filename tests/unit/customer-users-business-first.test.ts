import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Finding 21 (fix run 2026-10-01): "משתמשי לקוח" opens on the BUSINESSES —
 * one row per business, even with one user; a business with nobody says
 * "אין משתמשים" — a business opens to its users, a user to the unchanged
 * per-user screen, and the one search finds businesses and users alike.
 * The invitation lives inside the business's screen with the business
 * already chosen. No permission, reset or access logic moved.
 */

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const read = (rel: string) => readFileSync(join(repoRoot, rel), 'utf8');

describe('the web screen', () => {
  const source = read('apps/admin-web/src/app/(app)/customer-users/page.tsx');

  it('opens on the businesses, empty ones included and labelled', () => {
    expect(source).toContain("'אין משתמשים'");
    expect(source).toContain('businessHref');
    // One row per business, always: no single-user collapse rule remains.
    expect(source).not.toContain('businessSiteTitle');
  });

  it('searches businesses and users from the one box', () => {
    expect(source).toContain('matchingBusinesses');
    expect(source).toContain('matchingUsers');
    expect(source).toContain('חיפוש עסק או משתמש');
  });

  it('invites inside the business screen, the business already chosen', () => {
    expect(source).toContain('<HiddenField name="customer_id" value={business.id} />');
    // The form no longer asks WHICH business: no customer select inside it.
    expect(source).not.toContain('label="לקוח"\n              required');
  });

  it('keeps the per-user step: state, sites, reset', () => {
    expect(source).toContain('מצב החשבון והסניפים');
    expect(source).toContain('שליחת קישור לאיפוס');
    expect(source).toContain('site_access_present');
  });
});

describe('the phone screens', () => {
  it('the first screen lists businesses and the search opens both kinds', () => {
    const source = read('apps/mobile-app/app/staff/customer-users/index.tsx');
    expect(source).toContain("'אין משתמשים'");
    expect(source).toContain('/staff/customer-users/c/');
    expect(source).toContain('חיפוש עסק או משתמש');
    expect(source).not.toContain('businessSiteTitle');
  });

  it('the business screen holds the users and the invitation, business pre-chosen', () => {
    const source = read('apps/mobile-app/app/staff/customer-users/c/[customerId].tsx');
    expect(source).toContain('הזמנת משתמש לקוח');
    expect(source).toContain('customer_id=${customerId}');
    expect(source).toContain('label="אין משתמשים."');
  });
});
