import { describe, expect, it } from 'vitest';

import {
  chargeAmountsFor,
  creditCeiling,
  defaultFreezeTerms,
  formatForDisplay,
  isFullSettlement,
  money,
  outstandingBalance,
  settlementAmount,
  sosCallOutPrice,
  vatFor,
} from '@argaman/business-rules';
import type { MoneyString } from '@argaman/shared-types';

import { formatMoney as webFormatMoney } from '../../apps/admin-web/src/lib/format.ts';
import { formatMoney as phoneFormatMoney } from '../../packages/mobile-core/src/format.ts';

/**
 * Rounding and VAT: the one rule, on every billing path.
 *
 * The rule the code implements, stated once:
 *
 *   1. **Nothing typed is rounded.** Every amount a person enters — a plan's
 *      monthly price, an overage's cost, a quote's agreed price, a catalog
 *      surcharge, an agreed SOS rate, a credit, a payment — has at most two
 *      decimals or is refused (`moneySchema`, `money()`); it is stored exactly
 *      in numeric(12,2).
 *   2. **A computed line is rounded once, to the agora, half away from zero.**
 *      There are two: an SOS call's time beyond the first hour (rate ×
 *      milliseconds ÷ 3,600,000 — DECISIONS.md section 32, "rounded half away
 *      from zero at the last agora"), and the default freeze price (half the
 *      plan). The call-out fee is the rate itself, never rounded.
 *   3. **VAT is per charge**: 18% of that charge's net, rounded once, half away
 *      from zero, stored beside it. Never VAT on a sum of charges.
 *   4. **Everything after is exact addition of stored agorot**: a charge's
 *      total (net + VAT), the payment that must equal it, the credit ceiling
 *      (the total, 3,776 on 3,200 — DECISIONS.md section 31), the open
 *      balance, every dashboard sum.
 *   5. **Display never rounds**: the decimal string is grouped, `₪1,234.50`,
 *      the same on the web, the phone, the portal and in an API message.
 *
 * The expected figures below are worked by hand, not by the code under test.
 * The database half — stored vs API vs screen, and Postgres's own rounding —
 * is `tests/integration/money-rounding.test.ts`.
 */

describe('VAT: 18% of the charge net, rounded once to the agora, half away from zero', () => {
  // [net, exact 18%, VAT]
  const cases: [string, string, string][] = [
    ['0.01', '0.0018', '0.00'],
    ['0.03', '0.0054', '0.01'],
    ['0.25', '0.045', '0.05'], // exactly half an agora: up
    ['0.75', '0.135', '0.14'], // exactly half: up
    ['2.75', '0.495', '0.50'], // exactly half: up
    ['12.50', '2.25', '2.25'],
    ['133.33', '23.9994', '24.00'],
    ['499.93', '89.9874', '89.99'],
    ['533.33', '95.9994', '96.00'],
    ['604.44', '108.7992', '108.80'],
    ['999.97', '179.9946', '179.99'],
    ['1000.25', '180.045', '180.05'], // exactly half: up
    ['1234.58', '222.2244', '222.22'],
    ['2400.00', '432.00', '432.00'],
    ['3200.00', '576.00', '576.00'],
    ['5267.49', '948.1482', '948.15'], // the real SOS charge on Staging
    ['9999999999.99', '1799999999.9982', '1800000000.00'], // the largest numeric(12,2)
  ];

  it.each(cases)('%s → exactly %s → VAT %s', (net, _exact, vat) => {
    expect(vatFor(net)).toBe(vat);
    expect(chargeAmountsFor(net)).toEqual({ amount: net, vatAmount: vat });
  });
});

describe('SOS: the rate covers the first hour; time beyond it at the same rate, to the millisecond, rounded once', () => {
  const HOUR = 3_600_000;
  const MIN = 60_000;
  // [rate, time on site, what the time beyond the hour is worth exactly, amount, VAT, total]
  const cases: [string, number, string, string, string, string][] = [
    // A third of an hour: 400 × 20/60 = 133.333…
    ['400.00', 80 * MIN, '133.3333…', '533.33', '96.00', '629.33'],
    // 59 minutes 59 seconds: inside the first hour, the call-out fee alone.
    ['300.00', 59 * MIN + 59_000, '0', '300.00', '54.00', '354.00'],
    // 1:59:59 — 250 × 3,599 s / 3,600 s = 249.93055…
    ['250.00', HOUR + 59 * MIN + 59_000, '249.9305…', '499.93', '89.99', '589.92'],
    // A millisecond past the hour: 300 × 1/3,600,000 = 0.00008: nothing.
    ['300.00', HOUR + 1, '0.0000833…', '300.00', '54.00', '354.00'],
    // 60 ms past: 300 × 60/3,600,000 = 0.005, exactly half an agora: up.
    ['300.00', HOUR + 60, '0.005', '300.01', '54.00', '354.01'],
    // 300.01 for half an hour more: 150.005, exactly half: up.
    ['300.01', HOUR + 30 * MIN, '150.005', '450.02', '81.00', '531.02'],
    // 333.33 for half an hour more: 166.665 → 166.67, and 333.33 + 166.67 = 500.
    ['333.33', HOUR + 30 * MIN, '166.665', '500.00', '90.00', '590.00'],
    // Ten hours at 250: 250 + 9 × 250.
    ['250.00', 10 * HOUR, '2250', '2500.00', '450.00', '2950.00'],
    // A large rate over a long call, still exact.
    ['99999.99', 100 * HOUR, '9899999.01', '9999999.00', '1799999.82', '11799998.82'],
  ];

  it.each(cases)(
    'rate %s for %i ms: beyond the hour %s → %s, VAT %s, total %s',
    (rate, durationMs, _exact, amount, vat, total) => {
      const price = sosCallOutPrice({ durationMs, rate });
      expect(price.ok && price.amount).toBe(amount);
      const charge = chargeAmountsFor(amount);
      expect(charge.vatAmount).toBe(vat);
      expect(settlementAmount({ ...charge, status: 'unpaid' })).toBe(total);
    },
  );

  it('rounds the part beyond the hour once, and adds the fee to it unrounded', () => {
    const price = sosCallOutPrice({ durationMs: 80 * MIN, rate: '400.00' });
    expect(price).toMatchObject({
      ok: true,
      rate: '400.00',
      extraAmount: '133.33',
      amount: '533.33',
    });
  });

  it('prices by the millisecond, while the description reads whole seconds (reported, not changed)', () => {
    // 90 min 40.65 s at 400: 400 × 1,840.65 s / 3,600 s = 204.5166… → 204.52.
    // Read as 30 min 40 s, as the charge description prints it, the same
    // arithmetic gives 204.44. DECISIONS.md section 32 fixes milliseconds.
    const price = sosCallOutPrice({ durationMs: 90 * MIN + 40_650, rate: '400.00' });
    expect(price).toMatchObject({ ok: true, extraAmount: '204.52', amount: '604.52' });
  });
});

describe('the default freeze price: half the plan, rounded once, half away from zero', () => {
  const terms = (monthlyPrice: string) => ({
    planType: 'standard' as const,
    visitsPerMonth: 4,
    hoursPerVisit: '3.00',
    monthlyPrice: monthlyPrice as MoneyString,
    minVisitsGuaranteed: null,
  });

  it.each([
    ['2400.00', '1200.00'],
    ['2400.01', '1200.01'], // 1,200.005: half, up
    ['999.99', '500.00'], // 499.995: half, up
    ['0.01', '0.01'], // 0.005: half, up
    ['0.03', '0.02'], // 0.015: half, up
  ])('%s → %s', (price, frozen) => {
    expect(defaultFreezeTerms(terms(price)).monthlyPrice).toBe(frozen);
  });
});

describe('after VAT, only exact addition of stored agorot', () => {
  const charge = (amount: string, vatAmount: string, status: 'unpaid' | 'paid' = 'unpaid') => ({
    amount,
    vatAmount,
    status,
  });

  it('asks a payment for exactly the total, and refuses an agora either way', () => {
    const sos = charge('533.33', '96.00');
    expect(settlementAmount(sos)).toBe('629.33');
    expect(isFullSettlement(sos, '629.33')).toBe(true);
    expect(isFullSettlement(sos, '629.32')).toBe(false);
    expect(isFullSettlement(sos, '629.34')).toBe(false);
    // A third decimal is refused, never silently truncated to match.
    expect(() => money('629.330')).toThrow(RangeError);
  });

  it('caps a credit at the charge with VAT: 3,776 on 3,200, then what is left', () => {
    const plan = charge('3200.00', '576.00');
    expect(creditCeiling({ charge: plan, alreadyCredited: [], proposed: '3776.00' })).toEqual({
      exceeds: false,
      remaining: '3776.00',
      chargeTotal: '3776.00',
    });
    expect(creditCeiling({ charge: plan, alreadyCredited: [], proposed: '3776.01' }).exceeds).toBe(
      true,
    );
    const sos = charge('533.33', '96.00');
    expect(creditCeiling({ charge: sos, alreadyCredited: ['100.00'], proposed: '529.33' })).toEqual(
      { exceeds: false, remaining: '529.33', chargeTotal: '629.33' },
    );
    expect(
      creditCeiling({ charge: sos, alreadyCredited: ['100.00'], proposed: '529.34' }).exceeds,
    ).toBe(true);
  });

  it('adds up the balance from each charge as it stands — never VAT on the sum of the nets', () => {
    // Three charges of 0.03: each 0.03 + 0.01 VAT = 0.04, the balance 0.12.
    // VAT on the sum (0.09 × 18% = 0.0162 → 0.02) would give 0.11: an agora
    // the customer's three invoices do not add up to.
    const three = [charge('0.03', '0.01'), charge('0.03', '0.01'), charge('0.03', '0.01')];
    expect(outstandingBalance({ charges: three, creditNotes: [] })).toBe('0.12');
    expect(vatFor('0.09')).toBe('0.02');

    // The six-path example of tests/integration/money-rounding.test.ts: the
    // VAT lines add up to 582.90, VAT on the sum of the nets would be 582.89.
    const lines = [
      charge('1000.25', '180.05'),
      charge('0.75', '0.14'),
      charge('2.75', '0.50'),
      charge('1234.58', '222.22'),
      charge('500.00', '90.00'),
      charge('499.93', '89.99'),
    ];
    expect(outstandingBalance({ charges: lines, creditNotes: [] })).toBe('3821.16');
    expect(vatFor('3238.26')).toBe('582.89');
    // Paid charges drop out; credits subtract exactly.
    expect(
      outstandingBalance({
        charges: [...lines.slice(1), { ...lines[0]!, status: 'paid' }],
        creditNotes: [{ amount: '0.89' }],
      }),
    ).toBe('2639.97');
  });
});

describe('display: one text for one amount, on every screen and in every message', () => {
  const cases: [string, string][] = [
    ['0.00', '₪0.00'],
    ['0.05', '₪0.05'],
    ['629.33', '₪629.33'],
    ['3776.00', '₪3,776.00'],
    ['-1.50', '₪-1.50'],
    ['1800000000.00', '₪1,800,000,000.00'],
    ['9999999999.99', '₪9,999,999,999.99'],
    // Sixteen significant digits: a float put this on .98.
    ['99999999999999.99', '₪99,999,999,999,999.99'],
  ];

  it.each(cases)('%s reads %s', (value, text) => {
    expect(webFormatMoney(value)).toBe(text);
    expect(phoneFormatMoney(value)).toBe(text);
    expect(formatForDisplay(value)).toBe(text);
  });
});
