import { describe, expect, it } from 'vitest';

import { INITIAL_PASSWORD_SHAPE, generateInitialPassword } from './passwords.ts';

describe('the initial password (DECISIONS.md §8)', () => {
  it('has the published shape: four unambiguous groups of four', () => {
    for (let round = 0; round < 50; round += 1) {
      const password = generateInitialPassword();
      expect(password).toMatch(INITIAL_PASSWORD_SHAPE);
      // Long enough to be a real credential, not a PIN.
      expect(password.replaceAll('-', '').length).toBe(16);
    }
  });

  it('never contains the letters people mistake for digits', () => {
    // Crockford's rule: I, L, O and U are out, so a written 0 or 1 is always
    // the digit and never an argument. Lowercase never appears at all.
    for (let round = 0; round < 50; round += 1) {
      expect(generateInitialPassword()).not.toMatch(/[ILOUa-z]/);
    }
  });

  it('draws from the whole source, not a corner of it', () => {
    // Two consecutive passwords agreeing would mean the randomness is not
    // being consumed; 80 bits do not collide by accident.
    expect(generateInitialPassword()).not.toBe(generateInitialPassword());
  });

  it('maps the random bytes uniformly (byte & 31, no modulo bias)', () => {
    const fixed = (bytes: Uint8Array) => {
      bytes.fill(255); // & 31 === 31 -> 'Z' for every symbol
      return bytes;
    };
    expect(generateInitialPassword(fixed)).toBe('ZZZZ-ZZZZ-ZZZZ-ZZZZ');
  });
});
