import { describe, expect, it } from 'vitest';

import {
  RECOVERY_CODE_ALPHABET,
  RECOVERY_CODE_HASH_ITERATIONS,
  formatRecoveryCode,
  generateRecoveryCode,
  generateRecoveryCodes,
  hashRecoveryCode,
  normalizeRecoveryCode,
  verifyRecoveryCode,
} from './recovery-codes.ts';

/**
 * The recovery codes' pure half: what a code looks like, how typing is
 * forgiven, and what is stored in its place (Doc 2 §19.2). The table, the
 * single use and the rate limit are proven against a database in
 * tests/integration/mfa.test.ts.
 */

/** The shape migration 20260927430000 enforces on `code_hash`. */
const STORED_SHAPE = /^pbkdf2-sha256\$[0-9]{4,7}\$[A-Za-z0-9_-]{16,}\$[A-Za-z0-9_-]{40,}$/;

describe('a recovery code', () => {
  it('is twelve symbols of Crockford base-32, shown in three groups of four', () => {
    const code = generateRecoveryCode();
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(RECOVERY_CODE_ALPHABET).toHaveLength(32);
    for (const confusable of ['I', 'L', 'O', 'U']) {
      expect(RECOVERY_CODE_ALPHABET).not.toContain(confusable);
    }
  });

  it('maps random bytes onto the alphabet without bias', () => {
    // Every byte value lands on alphabet[byte & 31]: 256 values, eight per
    // symbol, exactly uniform.
    const counts = new Map<string, number>();
    for (let byte = 0; byte < 256; byte += 1) {
      const code = generateRecoveryCode((bytes) => bytes.fill(byte));
      const symbol = code[0]!;
      counts.set(symbol, (counts.get(symbol) ?? 0) + 1);
    }
    expect(counts.size).toBe(32);
    expect(new Set(counts.values())).toEqual(new Set([8]));
  });

  it('comes ten to a set, all different', () => {
    const codes = generateRecoveryCodes(10);
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
  });

  it('draws again rather than repeating a code', () => {
    // A source that repeats itself once: the set still ends up with distinct codes.
    let call = 0;
    const codes = generateRecoveryCodes(2, (bytes) => bytes.fill(call++ < 2 ? 1 : 2));
    expect(codes).toEqual(['1111-1111-1111', '2222-2222-2222']);
  });
});

describe('typing a code', () => {
  it('ignores case, spaces and dashes of every kind', () => {
    expect(normalizeRecoveryCode('abcd-efgh-jkmn')).toBe('ABCDEFGHJKMN');
    expect(normalizeRecoveryCode(' ABCD EFGH JKMN ')).toBe('ABCDEFGHJKMN');
    expect(normalizeRecoveryCode('ABCD–EFGH—JKMN')).toBe('ABCDEFGHJKMN');
  });

  it('reads the letters a person mistakes for digits as the digits', () => {
    expect(normalizeRecoveryCode('OOOO-IIII-LLLL')).toBe('000011111111');
  });

  it('refuses anything that cannot be a code, before any hashing', () => {
    expect(normalizeRecoveryCode('')).toBeNull();
    expect(normalizeRecoveryCode('ABCD-EFGH-JKM')).toBeNull();
    expect(normalizeRecoveryCode('ABCD-EFGH-JKMNP')).toBeNull();
    expect(normalizeRecoveryCode('ABCD-EFGH-JKMU')).toBeNull();
    expect(normalizeRecoveryCode('ABCD-EFGH-JK!N')).toBeNull();
  });

  it('round-trips a generated code', () => {
    const code = generateRecoveryCode();
    expect(formatRecoveryCode(normalizeRecoveryCode(code)!)).toBe(code);
  });
});

describe('what is stored instead of the code', () => {
  it('is a salted PBKDF2-SHA256 hash in the shape the database enforces', async () => {
    const code = normalizeRecoveryCode(generateRecoveryCode())!;
    const stored = await hashRecoveryCode(code);

    expect(stored).toMatch(STORED_SHAPE);
    expect(stored.startsWith(`pbkdf2-sha256$${String(RECOVERY_CODE_HASH_ITERATIONS)}$`)).toBe(true);
    expect(stored).not.toContain(code);
    expect(stored).not.toContain(formatRecoveryCode(code));
  });

  it('never looks like a code, so the database constraint refuses plaintext', () => {
    const code = generateRecoveryCode();
    expect(code).not.toMatch(STORED_SHAPE);
    expect(normalizeRecoveryCode(code)).not.toMatch(STORED_SHAPE);
  });

  it('salts each code separately: the same code never hashes alike twice', async () => {
    const code = normalizeRecoveryCode(generateRecoveryCode())!;
    const first = await hashRecoveryCode(code);
    const second = await hashRecoveryCode(code);
    expect(first).not.toBe(second);
    expect(await verifyRecoveryCode(code, first)).toBe(true);
    expect(await verifyRecoveryCode(code, second)).toBe(true);
  });

  it('accepts the code and nothing else', async () => {
    const code = normalizeRecoveryCode(generateRecoveryCode())!;
    const other = normalizeRecoveryCode(generateRecoveryCode())!;
    const stored = await hashRecoveryCode(code);

    expect(await verifyRecoveryCode(code, stored)).toBe(true);
    expect(await verifyRecoveryCode(other, stored)).toBe(false);
  });

  it('refuses a stored value it cannot read rather than guessing', async () => {
    const code = normalizeRecoveryCode(generateRecoveryCode())!;
    const stored = await hashRecoveryCode(code, { iterations: 1_000 });
    const [scheme, , salt, hash] = stored.split('$');

    expect(await verifyRecoveryCode(code, stored)).toBe(true);
    expect(await verifyRecoveryCode(code, `sha256$1000$${salt!}$${hash!}`)).toBe(false);
    expect(await verifyRecoveryCode(code, `${scheme!}$1000$${salt!}`)).toBe(false);
    expect(await verifyRecoveryCode(code, `${stored}$extra`)).toBe(false);
    // Bounded work: an absurd iteration count is refused, not attempted.
    expect(await verifyRecoveryCode(code, `${scheme!}$99999999$${salt!}$${hash!}`)).toBe(false);
    expect(await verifyRecoveryCode(code, `${scheme!}$999$${salt!}$${hash!}`)).toBe(false);
    expect(await verifyRecoveryCode(code, code)).toBe(false);
  });
});
