import { describe, expect, it } from 'vitest';

import { balanceDisplay, isInCredit } from './charges.ts';

/**
 * A credit balance reads as a credit on every screen (release-gates round,
 * 2026-09-27). Staging's case: "מאפיית הבוקר — טלביה" owes 1,475.00 with VAT
 * and holds 100,099.00 of credits — a balance of -98,624.00, which the owner's
 * finance screen showed under "חובות פתוחים" as ₪-98,624.00.
 */

describe('balanceDisplay', () => {
  it('names a negative balance "יתרת זכות" and drops the sign', () => {
    expect(balanceDisplay('-98624.00')).toEqual({
      inCredit: true,
      label: 'יתרת זכות',
      amount: '98624.00',
    });
  });

  it('names a positive balance with the owed wording, unchanged', () => {
    expect(balanceDisplay('3776.00')).toEqual({
      inCredit: false,
      label: 'יתרה לתשלום',
      amount: '3776.00',
    });
  });

  it('treats zero as nothing owed and nothing held', () => {
    expect(balanceDisplay('0.00')).toEqual({
      inCredit: false,
      label: 'יתרה לתשלום',
      amount: '0.00',
    });
  });

  it("speaks in the screen's own words", () => {
    const labels = { owed: 'יתרה פתוחה של הסניף', credit: 'יתרת זכות של הסניף' };
    expect(balanceDisplay('-100.00', labels).label).toBe('יתרת זכות של הסניף');
    expect(balanceDisplay('100.00', labels).label).toBe('יתרה פתוחה של הסניף');
  });

  it('agrees with isInCredit, which the portal has used all along', () => {
    for (const balance of ['-0.01', '0.00', '0.01', '-98624.00', '3776.00']) {
      expect(balanceDisplay(balance).inCredit).toBe(isInCredit(balance));
    }
  });
});
