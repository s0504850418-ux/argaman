import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { customerSiteField } from '../../apps/admin-web/src/lib/forms.ts';

/**
 * Finding 15 (fix run 2026-10-01): wherever a WHERE is chosen — a new quote,
 * a new ticket, a new emergency, an expense, the board and list filters —
 * the first field is "לקוח (עסק)" and the branch field exists only when that
 * business has more than one branch. A single-branch business resolves to
 * its one site by itself. The site stays the entity underneath: the value
 * that travels is still a site id.
 */

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const read = (rel: string) => readFileSync(join(repoRoot, rel), 'utf8');

describe('the web resolver: customerSiteField', () => {
  it('reads only the branch field of the submitted business', () => {
    const data = new FormData();
    data.set('customer_id', 'c-1');
    data.set('site_id__c-1', 's-11');
    data.set('site_id__c-2', 's-22'); // another business's inert field
    expect(customerSiteField(data)).toBe('s-11');
  });

  it('resolves a single-branch business through its hidden field', () => {
    const data = new FormData();
    data.set('customer_id', 'c-only');
    data.set('site_id__c-only', 's-only');
    expect(customerSiteField(data)).toBe('s-only');
  });

  it('answers empty when no business, or no branch of a multi-branch one', () => {
    expect(customerSiteField(new FormData())).toBe('');
    const data = new FormData();
    data.set('customer_id', 'c-multi');
    data.set('site_id__c-multi', '');
    expect(customerSiteField(data)).toBe('');
  });
});

describe('the shared pickers hold the business-first shape', () => {
  it('mobile: the picker resolves a single-branch business on the spot and gates the branch field', () => {
    const picker = read('apps/mobile-app/src/components/customer-site-picker.tsx');
    // One branch: resolved the moment the business is picked.
    expect(picker).toContain('picked.sites.length === 1');
    // The branch field exists only for a multi-branch business.
    expect(picker).toContain('chosen.sites.length > 1');
    expect(picker).toContain("customerLabel = 'לקוח (עסק)'");
  });

  it('web: the form field hides every branch block and reveals by the checked business alone', () => {
    const field = read('apps/admin-web/src/components/customer-site-field.tsx');
    expect(field).toContain('[data-branch]{display:none}');
    expect(field).toContain(':has(select[name="customer_id"] option[value="');
    expect(field).toContain("customerLabel = 'לקוח (עסק)'");
    // A single-branch business rides a hidden field, not a select.
    expect(field).toContain('HiddenField key={id} name={`site_id__${id}`}');
  });

  const MOBILE_FORMS = [
    'apps/mobile-app/app/staff/quotes/new.tsx',
    'apps/mobile-app/app/staff/tickets/new.tsx',
    'apps/mobile-app/app/staff/sos/new.tsx',
  ];
  it.each(MOBILE_FORMS)('%s opens with the picker, not a flat site list', (rel) => {
    const source = read(rel);
    expect(source).toContain('<CustomerSitePicker');
    expect(source).not.toContain('siteSelectGroups');
  });

  const MOBILE_FILTERS = [
    'apps/mobile-app/app/staff/tickets/index.tsx',
    'apps/mobile-app/app/staff/visits/index.tsx',
    'apps/mobile-app/app/staff/finance/charges.tsx',
    'apps/mobile-app/app/staff/audit/index.tsx',
  ];
  it.each(MOBILE_FILTERS)('%s filters through the picker', (rel) => {
    const source = read(rel);
    expect(source).toContain('<CustomerSitePicker');
    expect(source).toContain('allLabel="כל הלקוחות"');
  });

  const WEB_FORMS = [
    'apps/admin-web/src/app/(app)/quotes/page.tsx',
    'apps/admin-web/src/app/(app)/tickets/page.tsx',
    'apps/admin-web/src/app/(app)/scheduling/page.tsx',
    'apps/admin-web/src/app/(app)/finance/page.tsx',
    'apps/admin-web/src/app/(app)/expenses/page.tsx',
  ];
  it.each(WEB_FORMS)('%s submits through CustomerSiteFormField and resolves it', (rel) => {
    const source = read(rel);
    expect(source).toContain('<CustomerSiteFormField');
    expect(source).toContain('customerSiteField(formData)');
  });

  const WEB_FILTERS = [
    'apps/admin-web/src/app/(app)/tickets/page.tsx',
    'apps/admin-web/src/app/(app)/scheduling/page.tsx',
    'apps/admin-web/src/app/(app)/finance/page.tsx',
    'apps/admin-web/src/app/(app)/audit/page.tsx',
  ];
  it.each(WEB_FILTERS)('%s gates the branch filter on a multi-branch business', (rel) => {
    const source = read(rel);
    expect(source).toContain('label="לקוח (עסק)"');
    expect(source).toContain('panelCustomerSites.length > 1');
  });

  it('web SOS: the choose-where step asks for the business first', () => {
    const source = read('apps/admin-web/src/app/(app)/sos/page.tsx');
    expect(source).toContain('label="לקוח (עסק)"');
    expect(source).toContain('pickedCustomerSites.length > 1');
    expect(source).toContain('pickedCustomerSites.length === 1');
  });
});
