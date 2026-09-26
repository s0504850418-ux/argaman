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
    expect(SOS_BILLING_EXPLANATION).toContain('קריאות חירום שטופלו מחויבות בהרצה זו');
  });

  it('names the plan rates in use, and that the rate includes the first hour', () => {
    for (const fee of SOS_HOURLY_RATE_OPTIONS) {
      expect(SOS_BILLING_EXPLANATION).toContain(String(Number(fee)));
    }
    expect(SOS_BILLING_EXPLANATION).toContain('במסלולים: 400, 300, 250 או 200 ₪');
    expect(SOS_BILLING_EXPLANATION).toContain('הכוללים את שעת העבודה הראשונה');
  });

  it('says the contract terms come first, then the plan in force when the call was opened', () => {
    expect(SOS_BILLING_EXPLANATION).toContain(
      'התעריף נקרא מתנאי החוזה של הסניף שהיו בתוקף בעת פתיחת הקריאה, ואם אין — מהמסלול',
    );
  });

  it('says one rate prices every hour — and the arithmetic agrees', () => {
    expect(SOS_BILLING_EXPLANATION).toContain('וגם המחיר של כל שעה נוספת');
    expect(SOS_BILLING_EXPLANATION).not.toMatch(/300 ₪ בכל המסלולים/);
    for (const fee of SOS_HOURLY_RATE_OPTIONS) {
      expect(sosCallOutPrice({ durationMs: 30 * 60_000, rate: fee })).toMatchObject({
        ok: true,
        amount: fee,
      });
      // Two and a half hours: the rate, plus one and a half times the same rate.
      const rateAgorot = BigInt(fee.replace('.', ''));
      const extra = (rateAgorot * 3n) / 2n;
      const extraAmount = `${String(extra / 100n)}.${String(extra % 100n).padStart(2, '0')}`;
      expect(sosCallOutPrice({ durationMs: 150 * 60_000, rate: fee })).toMatchObject({
        ok: true,
        extraAmount,
      });
    }
  });

  it('says the clock runs to the departure, and a call with none waits for management', () => {
    expect(SOS_BILLING_EXPLANATION).toContain('מהגעת הטכנאי ועד יציאתו מהסניף');
    expect(SOS_BILLING_EXPLANATION).toContain('סגירת הקריאה היא פעולה מנהלית ואינה מחייבת');
    expect(SOS_BILLING_EXPLANATION).toContain('ממתינה להחלטת הנהלה');
  });

  it('says what is reported instead of billed, and how late arrival is handled', () => {
    expect(sosCallOutPrice({ durationMs: 60_000, rate: null })).toMatchObject({ ok: false });
    expect(SOS_BILLING_EXPLANATION).toContain('נסגרה מנהלית ללא ביצוע');
    expect(SOS_BILLING_EXPLANATION).toContain('ומופיעה ברשימת הבעיות של ההרצה');
    expect(SOS_BILLING_EXPLANATION).toContain(`יעד ${String(SOS_ARRIVAL_SLA_HOURS)} השעות`);
  });

  it('is what the finance screen renders, and the old claim is gone from every screen', () => {
    const finance = readFileSync(
      path.join(REPO_ROOT, 'apps/admin-web/src/app/(app)/finance/page.tsx'),
      'utf8',
    );
    expect(finance).toContain('{SOS_BILLING_EXPLANATION}');

    const stale = [
      /אף מסמך אינו קובע את מחירה/,
      /קריאות חירום אינן מחויבות/,
      /500 ₪/,
      // The per-hour reading replaced by DECISIONS.md section 32.
      /חצי שעה היא חצי מהתעריף/,
      /קריאת חירום לשעה/,
    ];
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
