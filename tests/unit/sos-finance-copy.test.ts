import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { sosCallOutPrice } from '@argaman/business-rules';
import { BILLABLE_SOURCES } from '@argaman/server-core';
import { SOS_ARRIVAL_SLA_HOURS, SOS_HOURLY_RATE_OPTIONS } from '@argaman/shared-types';

import { SOS_BILLING_EXPLANATION } from '../../apps/admin-web/src/lib/labels.ts';

/**
 * QA finding M2: the finance screen told management that an SOS call-out is
 * not billed by the run because no document prices one. The rule was confirmed
 * and the run bills them; the paragraph was never updated.
 *
 * Each statement the screen now makes is checked against the code that does
 * the thing, so the copy cannot drift from the billing run again unnoticed.
 */

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const full = path.join(directory, entry);
    if (entry === 'node_modules' || entry === '.next' || entry === '.expo') return [];
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(entry) ? [full] : [];
  });
}

describe('what the finance screen says about SOS billing', () => {
  it('says the run bills them, which it does', () => {
    expect(BILLABLE_SOURCES).toContain('sos');
    expect(SOS_BILLING_EXPLANATION).toContain('קריאות חירום שנסגרו מחויבות בהרצה זו');
  });

  it('names the package rates in use, and that the package decides', () => {
    for (const rate of SOS_HOURLY_RATE_OPTIONS) {
      expect(SOS_BILLING_EXPLANATION).toContain(String(Number(rate)));
    }
    expect(SOS_BILLING_EXPLANATION).toContain('400, 300, 250 או 200 ₪ לשעה, לפי החבילה');
  });

  it('says the plan version is the one in force when the call was raised', () => {
    expect(SOS_BILLING_EXPLANATION).toContain('המסלול שהיה בתוקף ביום פתיחת הקריאה');
  });

  it('says proportional, with no rounding and no minimum — and the arithmetic agrees', () => {
    expect(SOS_BILLING_EXPLANATION).toContain('יחסי לזמן בפועל');
    expect(SOS_BILLING_EXPLANATION).toContain('ללא עיגול לשעה או לדקה');
    expect(SOS_BILLING_EXPLANATION).toContain('ללא חיוב מינימום');

    for (const rate of SOS_HOURLY_RATE_OPTIONS) {
      const half = sosCallOutPrice({ durationMs: 30 * 60_000, hourlyRate: rate });
      expect(half).toMatchObject({ ok: true, amount: (Number(rate) / 2).toFixed(2) });
    }
    // Ninety minutes and forty seconds is neither 90 nor 91 minutes.
    expect(
      sosCallOutPrice({ durationMs: 90 * 60_000 + 40_000, hourlyRate: '400.00' }),
    ).toMatchObject({ amount: '604.44' });
    // Five minutes is not promoted to a minimum.
    expect(sosCallOutPrice({ durationMs: 5 * 60_000, hourlyRate: '300.00' })).toMatchObject({
      amount: '25.00',
    });
  });

  it('says what is reported instead of billed, and how late arrival is handled', () => {
    expect(sosCallOutPrice({ durationMs: 60_000, hourlyRate: null })).toMatchObject({ ok: false });
    expect(SOS_BILLING_EXPLANATION).toContain('אינה מחויבת ומדווחת בסיכום ההרצה');
    expect(SOS_BILLING_EXPLANATION).toContain(`יעד ${String(SOS_ARRIVAL_SLA_HOURS)} השעות`);
  });

  it('is what the finance screen renders, and the old claim is gone from every screen', () => {
    const finance = readFileSync(
      path.join(REPO_ROOT, 'apps/admin-web/src/app/(app)/finance/page.tsx'),
      'utf8',
    );
    expect(finance).toContain('{SOS_BILLING_EXPLANATION}');

    const stale = [/אף מסמך אינו קובע את מחירה/, /קריאות חירום אינן מחויבות/, /500 ₪/];
    for (const file of [
      ...sourceFiles(path.join(REPO_ROOT, 'apps/admin-web/src')),
      ...sourceFiles(path.join(REPO_ROOT, 'apps/mobile-app/app')),
      ...sourceFiles(path.join(REPO_ROOT, 'apps/mobile-app/src')),
      ...sourceFiles(path.join(REPO_ROOT, 'packages/client-core/src')),
    ]) {
      const text = readFileSync(file, 'utf8');
      for (const pattern of stale) {
        expect(text, path.relative(REPO_ROOT, file)).not.toMatch(pattern);
      }
    }
  });
});
