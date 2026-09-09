import { describe, expect, it } from 'vitest';

import {
  ZERO,
  add,
  allocate,
  compare,
  equals,
  money,
  multiplyByRatio,
  percentageOf,
  subtract,
  sum,
  toMoneyString,
} from './money.ts';

/**
 * Doc 2 section 6 bans floating point for money. These tests are the proof
 * that the ban actually holds, using the figures that expose it: the classic
 * 0.1 + 0.2, a VAT calculation with a half-agora remainder, and a split that
 * has to reconcile to the agora.
 */

describe('parsing and formatting', () => {
  it('round-trips a decimal string exactly', () => {
    for (const value of ['0.00', '1.00', '1234.56', '-42.42', '999999999.99']) {
      expect(toMoneyString(money(value))).toBe(value);
    }
  });

  it('pads a whole number to two places', () => {
    expect(toMoneyString(money('7'))).toBe('7.00');
    expect(toMoneyString(money('7.5'))).toBe('7.50');
  });

  it('refuses more precision than the schema can store', () => {
    // Silently truncating a third decimal is how a rounding dispute starts.
    expect(() => money('1.005')).toThrow(/decimal places/);
  });

  it('refuses anything that is not a decimal number', () => {
    for (const value of ['', 'abc', '1.2.3', '1,234.00', '1e5', ' ']) {
      expect(() => money(value), `${JSON.stringify(value)} should be rejected`).toThrow();
    }
  });
});

describe('arithmetic without floating point', () => {
  it('adds 0.10 and 0.20 to exactly 0.30', () => {
    // The canonical float failure: 0.1 + 0.2 is 0.30000000000000004 as numbers.
    expect(toMoneyString(add('0.10', '0.20'))).toBe('0.30');
  });

  it('sums a long list without drift', () => {
    const values = Array.from({ length: 1000 }, () => '0.01');
    expect(toMoneyString(sum(values))).toBe('10.00');
  });

  it('subtracts to a negative result', () => {
    expect(toMoneyString(subtract('100.00', '250.50'))).toBe('-150.50');
  });

  it('compares without tolerance games', () => {
    expect(compare('10.00', '10.00')).toBe(0);
    expect(compare('10.00', '10.01')).toBe(-1);
    expect(compare('10.01', '10.00')).toBe(1);
    expect(equals('0.30', add('0.10', '0.20'))).toBe(true);
  });

  it('starts from a zero that is really zero', () => {
    expect(toMoneyString(ZERO)).toBe('0.00');
  });
});

describe('rounding', () => {
  it('rounds half away from zero', () => {
    // 0.005 at the agora boundary: half-up gives 0.01, banker's gives 0.00.
    expect(toMoneyString(multiplyByRatio('0.01', 1n, 2n))).toBe('0.01');
    expect(toMoneyString(multiplyByRatio('0.03', 1n, 2n))).toBe('0.02');
    expect(toMoneyString(multiplyByRatio('-0.01', 1n, 2n))).toBe('-0.01');
  });

  it('computes VAT at 18% on a figure with a remainder', () => {
    // 99.99 * 0.18 = 17.9982, which rounds to 17.99 rather than 18.00.
    expect(toMoneyString(percentageOf('99.99', '18'))).toBe('18.00');
    expect(toMoneyString(percentageOf('100.00', '18'))).toBe('18.00');
    expect(toMoneyString(percentageOf('1.00', '18'))).toBe('0.18');
    expect(toMoneyString(percentageOf('0.03', '18'))).toBe('0.01');
  });

  it('refuses to divide by zero rather than producing infinity', () => {
    expect(() => multiplyByRatio('10.00', 1n, 0n)).toThrow();
  });
});

describe('splitting an amount', () => {
  it('distributes a remainder so the parts sum to the whole', () => {
    const parts = allocate('10.00', 3);
    expect(parts.map(toMoneyString)).toEqual(['3.34', '3.33', '3.33']);
    expect(toMoneyString(sum(parts))).toBe('10.00');
  });

  it('splits evenly when it divides evenly', () => {
    expect(allocate('9.00', 3).map(toMoneyString)).toEqual(['3.00', '3.00', '3.00']);
  });

  it('keeps the sign on a negative amount', () => {
    const parts = allocate('-10.00', 3);
    expect(toMoneyString(sum(parts))).toBe('-10.00');
  });

  it('refuses a nonsensical number of parts', () => {
    expect(() => allocate('10.00', 0)).toThrow();
    expect(() => allocate('10.00', 2.5)).toThrow();
  });
});
