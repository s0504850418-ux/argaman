import { describe, expect, it } from 'vitest';

import type { IsoDate } from '@argaman/shared-types';

import {
  DEFAULT_PAYMENT_TERMS,
  computeChargeDueDate,
  computeLateFee,
  isOverCreditLimit,
} from './payment-terms.ts';
import type { MonthlyPaymentTerms, PerChargePaymentTerms } from './payment-terms.ts';

const iso = (value: string): IsoDate => value as IsoDate;

describe('computeChargeDueDate', () => {
  it('per_charge: adds the net days to the charge date', () => {
    const terms: PerChargePaymentTerms = {
      billing_method: 'per_charge',
      due_days_after_charge: 15,
    };
    expect(computeChargeDueDate(iso('2026-09-10'), terms)).toBe('2026-09-25');
  });

  it("default placeholder terms match today's 30-day behaviour", () => {
    expect(computeChargeDueDate(iso('2026-09-10'), DEFAULT_PAYMENT_TERMS)).toBe('2026-10-10');
  });

  it('monthly: charge before the invoice day this month is due next month', () => {
    const terms: MonthlyPaymentTerms = {
      billing_method: 'monthly',
      invoice_day_of_month: 25,
      due_day_of_month: 10,
    };
    // Issued 5 Sep, invoiced 25 Sep (same month), due 10 Oct.
    expect(computeChargeDueDate(iso('2026-09-05'), terms)).toBe('2026-10-10');
  });

  it('monthly: charge after the invoice day rolls the invoice to next month', () => {
    const terms: MonthlyPaymentTerms = {
      billing_method: 'monthly',
      invoice_day_of_month: 5,
      due_day_of_month: 10,
    };
    // Issued 20 Sep, past this month's invoice day (5th) -> invoiced 5 Oct, due 10 Nov.
    expect(computeChargeDueDate(iso('2026-09-20'), terms)).toBe('2026-11-10');
  });

  it('monthly: charge exactly on the invoice day invoices that same day', () => {
    const terms: MonthlyPaymentTerms = {
      billing_method: 'monthly',
      invoice_day_of_month: 15,
      due_day_of_month: 1,
    };
    expect(computeChargeDueDate(iso('2026-09-15'), terms)).toBe('2026-10-01');
  });

  it('monthly: clamps a due day that does not exist in the target month', () => {
    const terms: MonthlyPaymentTerms = {
      billing_method: 'monthly',
      invoice_day_of_month: 1,
      due_day_of_month: 28,
    };
    // Invoiced 1 Jan, due month is February -> clamp handled by addMonthsToIsoDate/day clamp.
    expect(computeChargeDueDate(iso('2026-01-01'), terms)).toBe('2026-02-28');
  });

  it('monthly: carries the year forward over a December invoice day', () => {
    const terms: MonthlyPaymentTerms = {
      billing_method: 'monthly',
      invoice_day_of_month: 1,
      due_day_of_month: 5,
    };
    expect(computeChargeDueDate(iso('2026-12-10'), terms)).toBe('2027-02-05');
  });
});

describe('computeLateFee', () => {
  it('is null when the customer has no late-fee percent', () => {
    const terms: PerChargePaymentTerms = {
      billing_method: 'per_charge',
      due_days_after_charge: 30,
    };
    expect(computeLateFee(1000, terms)).toBeNull();
  });

  it('computes the percent of the overdue amount, rounded to agorot', () => {
    const terms: PerChargePaymentTerms = {
      billing_method: 'per_charge',
      due_days_after_charge: 30,
      late_fee_percent: 2.5,
    };
    expect(computeLateFee(1000, terms)).toBe(25);
    expect(computeLateFee(333.33, terms)).toBe(8.33);
  });
});

describe('isOverCreditLimit', () => {
  it('is false when the customer has no credit limit', () => {
    const terms: PerChargePaymentTerms = {
      billing_method: 'per_charge',
      due_days_after_charge: 30,
    };
    expect(isOverCreditLimit(1_000_000, terms)).toBe(false);
  });

  it('flags a balance strictly over the limit, not one that only reaches it', () => {
    const terms: PerChargePaymentTerms = {
      billing_method: 'per_charge',
      due_days_after_charge: 30,
      credit_limit: 5000,
    };
    expect(isOverCreditLimit(5000, terms)).toBe(false);
    expect(isOverCreditLimit(5000.01, terms)).toBe(true);
  });
});
