import { MONEY_SCALE } from '@argaman/shared-types';
import type { MoneyString } from '@argaman/shared-types';

/**
 * Money arithmetic that never touches a float.
 *
 * Doc 2 section 6 bans floating point for monetary values, and the schema
 * stores every amount as numeric(12,2). The moment such a value passes through
 * a JavaScript number it can no longer be trusted: 0.1 + 0.2 is not 0.3, and a
 * cent lost in a VAT calculation is a cent that never reconciles.
 *
 * So amounts are carried as decimal strings across every boundary — the API,
 * the database driver, the client — and arithmetic happens here on BigInt
 * minor units (agorot). The only place a Money becomes a number is a chart
 * axis, and that is a display decision, not a calculation.
 */

const SCALE = BigInt(10) ** BigInt(MONEY_SCALE);

export interface Money {
  /** Signed amount in minor units. 1234 means 12.34. */
  readonly minorUnits: bigint;
}

const DECIMAL_PATTERN = /^-?\d+(\.\d+)?$/;

export function money(value: string | Money): Money {
  if (typeof value !== 'string') return value;

  const trimmed = value.trim();
  if (!DECIMAL_PATTERN.test(trimmed)) {
    throw new RangeError(`Not a decimal amount: ${JSON.stringify(value)}`);
  }

  const negative = trimmed.startsWith('-');
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [whole = '0', fraction = ''] = unsigned.split('.');

  // More precision than the schema stores would be silently truncated later,
  // and a truncation nobody asked for is how rounding disputes start.
  if (fraction.length > MONEY_SCALE) {
    throw new RangeError(
      `Amount ${value} has more than ${MONEY_SCALE} decimal places; it cannot be stored exactly.`,
    );
  }

  const padded = fraction.padEnd(MONEY_SCALE, '0');
  const magnitude = BigInt(whole) * SCALE + BigInt(padded === '' ? '0' : padded);
  return { minorUnits: negative ? -magnitude : magnitude };
}

export const ZERO: Money = { minorUnits: 0n };

export function toMoneyString(value: Money): MoneyString {
  const negative = value.minorUnits < 0n;
  const magnitude = negative ? -value.minorUnits : value.minorUnits;
  const whole = magnitude / SCALE;
  const fraction = (magnitude % SCALE).toString().padStart(MONEY_SCALE, '0');
  return `${negative ? '-' : ''}${whole.toString()}.${fraction}` as MoneyString;
}

export function add(...values: readonly (Money | string)[]): Money {
  return { minorUnits: values.reduce<bigint>((sum, v) => sum + money(v).minorUnits, 0n) };
}

export function subtract(left: Money | string, right: Money | string): Money {
  return { minorUnits: money(left).minorUnits - money(right).minorUnits };
}

export function isNegative(value: Money | string): boolean {
  return money(value).minorUnits < 0n;
}

export function isZero(value: Money | string): boolean {
  return money(value).minorUnits === 0n;
}

export function compare(left: Money | string, right: Money | string): -1 | 0 | 1 {
  const difference = money(left).minorUnits - money(right).minorUnits;
  if (difference < 0n) return -1;
  if (difference > 0n) return 1;
  return 0;
}

export function equals(left: Money | string, right: Money | string): boolean {
  return compare(left, right) === 0;
}

/**
 * Multiplies by a rate, rounding half away from zero.
 *
 * Half-up is the convention Israeli invoicing uses, and picking it explicitly
 * matters more than which one it is: banker's rounding on the same figures
 * gives a different total, and a total that disagrees with the customer's own
 * arithmetic is a support call.
 *
 * The rate is expressed as a numerator over a denominator rather than as a
 * float, so a VAT rate of 18% is 18/100 exactly and never 0.18000000000000002.
 */
export function multiplyByRatio(
  value: Money | string,
  numerator: bigint,
  denominator: bigint,
): Money {
  if (denominator === 0n) throw new RangeError('Cannot multiply money by a zero denominator.');

  const base = money(value).minorUnits * numerator;
  const negative = base < 0n !== denominator < 0n;
  const magnitude = base < 0n ? -base : base;
  const absoluteDenominator = denominator < 0n ? -denominator : denominator;

  const quotient = magnitude / absoluteDenominator;
  const remainder = magnitude % absoluteDenominator;
  // Round half away from zero.
  const rounded = remainder * 2n >= absoluteDenominator ? quotient + 1n : quotient;

  return { minorUnits: negative ? -rounded : rounded };
}

/** Converts a percentage given as a decimal string (for example "18" or "17.5"). */
export function percentageOf(value: Money | string, percent: string): Money {
  const percentMoney = money(percent);
  return multiplyByRatio(value, percentMoney.minorUnits, SCALE * 100n);
}

/**
 * Splits an amount into parts that sum back to the original exactly.
 *
 * Dividing evenly and rounding each part independently loses or invents
 * agorot; the remainder is distributed one unit at a time instead, so the
 * parts always reconcile with the whole.
 */
export function allocate(value: Money | string, parts: number): Money[] {
  if (!Number.isInteger(parts) || parts <= 0) {
    throw new RangeError('allocate requires a positive whole number of parts.');
  }

  const total = money(value).minorUnits;
  const negative = total < 0n;
  const magnitude = negative ? -total : total;
  const divisor = BigInt(parts);

  const base = magnitude / divisor;
  let remainder = magnitude % divisor;

  return Array.from({ length: parts }, () => {
    const extra = remainder > 0n ? 1n : 0n;
    remainder -= extra;
    const amount = base + extra;
    return { minorUnits: negative ? -amount : amount };
  });
}

export function sum(values: Iterable<Money | string>): Money {
  let total = 0n;
  for (const value of values) total += money(value).minorUnits;
  return { minorUnits: total };
}

/**
 * Formats for display: `3776` becomes `₪3,776.00`. Never use the result in
 * arithmetic.
 *
 * The same text every screen shows (`formatMoney` in the web and in
 * mobile-core, `₪-1.50` for a negative balance), so a figure the API puts in
 * a message reads exactly like the figure beside it on the charge. Grouped by
 * walking the digits of the decimal string, never through a number: the
 * `Intl.NumberFormat` this replaced took a float, which put a sum of sixteen
 * significant digits on the wrong agora (99,999,999,999,999.99 came out as
 * .98), and it wrote the shekel sign after the figure, between bidi marks,
 * unlike any screen.
 */
export function formatForDisplay(value: Money | string, currency = 'ILS'): string {
  const asString = toMoneyString(money(value));
  const negative = asString.startsWith('-');
  const [whole = '0', fraction = ''] = (negative ? asString.slice(1) : asString).split('.');

  let grouped = '';
  for (let index = 0; index < whole.length; index += 1) {
    const fromEnd = whole.length - index;
    grouped += whole[index];
    if (fromEnd > 1 && fromEnd % 3 === 1) grouped += ',';
  }

  const symbol = currency === 'ILS' ? '₪' : `${currency} `;
  return `${symbol}${negative ? '-' : ''}${grouped}.${fraction}`;
}
