import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  FREEZE_DEFAULT_MIN_VISITS_GUARANTEED,
  FREEZE_DEFAULT_PRICE_RATIO,
  PLAN_CHANGE_NOTICE_DAYS,
  SOS_ARRIVAL_SLA_HOURS,
  SOS_HOURLY_RATE_OPTIONS,
  TIER_GAP_FLAG_RATIO,
  VAT_RATE,
} from '@argaman/shared-types';

/**
 * The four things this audit found have the same shape: a number lives in
 * two places, a decision changed one of them, and nobody went back to check
 * the other. ERD.md said "three" SOS rates after a fourth had been priced
 * (DECISIONS.md §1/§29); PERMISSION_MATRIX.md kept describing a tenant-
 * boundary override `DECISIONS.md` §35 had permanently removed; two matrix
 * rows described a check no route ever wired up; DECISIONS.md §30 named
 * constants a later amendment (§37) had already replaced. All four were
 * found by reading, one document at a time, by hand. The next one will not
 * be, unless a number that appears in both a frozen document's prose and
 * `constants.ts` is compared by a test instead of by memory.
 *
 * This does not (and cannot) catch every kind of drift — a business rule
 * with no literal number in either place is out of its reach, and so is a
 * document that simply never states the number at all (VAT is intentionally
 * like that: DECISIONS.md:768 names `VAT_RATE` by identifier rather than
 * spelling out "18%", precisely so there is nothing here to fall out of
 * sync — the one hazard on that front is a *hardcoded* 0.18 outside the
 * constant, checked at the bottom of this file instead). What it does catch
 * is the specific, recurring failure this audit surfaced: a frozen document
 * spells out a number in prose, a later change updates the constant, and
 * the sentence is never revisited.
 */

const DECISIONS = readFileSync(
  fileURLToPath(new URL('../../docs/DECISIONS.md', import.meta.url)),
  'utf8',
);
const STATE_MACHINES = readFileSync(
  fileURLToPath(new URL('../../docs/STATE_MACHINES.md', import.meta.url)),
  'utf8',
);
const PRE_IMPLEMENTATION_CHECKLIST = readFileSync(
  fileURLToPath(new URL('../../docs/PRE_IMPLEMENTATION_CHECKLIST.md', import.meta.url)),
  'utf8',
);

/** Pulls every integer out of a matched sentence, in the order they appear. */
function numbersIn(text: string, anchor: RegExp): number[] {
  const match = anchor.exec(text);
  if (!match) {
    throw new Error(`Anchor sentence not found — the doc's wording moved: ${anchor}`);
  }
  return [...match[0].matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
}

/** `numbers[index]`, narrowed to `number` — throws instead of typechecking as `number | undefined`. */
function nth(numbers: number[], index: number): number {
  const value = numbers[index];
  if (value === undefined) {
    throw new Error(`Expected a number at index ${index}, found only ${numbers.length}`);
  }
  return value;
}

describe('frozen-doc prose numbers vs. constants.ts', () => {
  it('DECISIONS.md §1: the SOS hourly rates in prose match SOS_HOURLY_RATE_OPTIONS', () => {
    const inDoc = numbersIn(DECISIONS, /Four rates are in use:[^.]*ILS per hour/);
    const inCode = SOS_HOURLY_RATE_OPTIONS.map(Number);

    expect(
      inDoc.sort((a, b) => b - a),
      'DECISIONS.md §1 and SOS_HOURLY_RATE_OPTIONS disagree on which SOS rates exist — ' +
        'update whichever one is stale, and check ERD.md §3 too (this is exactly how it went stale before).',
    ).toEqual(inCode.sort((a, b) => b - a));
  });

  it('STATE_MACHINES.md §3: the SOS arrival SLA matches SOS_ARRIVAL_SLA_HOURS', () => {
    const hours = nth(numbersIn(STATE_MACHINES, /the 3-hour SLA/), 0);

    expect(hours).toBe(SOS_ARRIVAL_SLA_HOURS);
  });

  it('DECISIONS.md §40: the tier-gap flag threshold matches TIER_GAP_FLAG_RATIO', () => {
    const percent = nth(
      numbersIn(
        DECISIONS,
        /A gap of more than \d+% of\s+the tier's hour \(`TIER_GAP_FLAG_RATIO`\)/,
      ),
      0,
    );

    expect(percent / 100).toBe(TIER_GAP_FLAG_RATIO);
  });

  it('PRE_IMPLEMENTATION_CHECKLIST.md §1: the freeze default matches FREEZE_DEFAULT_PRICE_RATIO / FREEZE_DEFAULT_MIN_VISITS_GUARANTEED', () => {
    const numbers = numbersIn(
      PRE_IMPLEMENTATION_CHECKLIST,
      /Freeze default \(\d+% price \/ \d+ visits minimum/,
    );
    const percent = nth(numbers, 0);
    const visits = nth(numbers, 1);

    expect(percent / 100).toBe(FREEZE_DEFAULT_PRICE_RATIO);
    expect(visits).toBe(FREEZE_DEFAULT_MIN_VISITS_GUARANTEED);
  });

  it('STATE_MACHINES.md §7: the plan-change notice period matches PLAN_CHANGE_NOTICE_DAYS', () => {
    const days = nth(numbersIn(STATE_MACHINES, /today \+ \d+ days for standard changes/), 0);

    expect(days).toBe(PLAN_CHANGE_NOTICE_DAYS);
  });
});

describe('VAT_RATE has no doc-prose duplicate to drift, but one hardcoded literal to watch', () => {
  it('DECISIONS.md never spells VAT out as a percentage (it names the constant instead — keep it that way)', () => {
    // If this starts failing, someone wrote "18%" into a frozen doc instead of
    // pointing at VAT_RATE — the one pattern that makes the other five checks
    // in this file necessary in the first place. Put the identifier back.
    expect(/\b18%|\b0\.18\b/.test(DECISIONS)).toBe(false);
  });

  it("the demo-seed migration's hardcoded 0.18 literals still equal VAT_RATE", () => {
    // SQL cannot import a TypeScript constant, so the one place VAT is
    // duplicated as a raw literal is supabase/migrations/20260927300100_demo_month_on_staging.sql.
    // This is the canary: if VAT_RATE ever changes, this fails and says where
    // else to look — the migration itself is frozen (already applied to
    // Staging) and is not the fix, updating VAT_RATE's callers is.
    const migration = readFileSync(
      fileURLToPath(
        new URL(
          '../../supabase/migrations/20260927300100_demo_month_on_staging.sql',
          import.meta.url,
        ),
      ),
      'utf8',
    );
    const literals = [...migration.matchAll(/\* (0\.\d+)/g)].map((m) => Number(m[1]));

    expect(
      literals.length,
      'the seed migration no longer hardcodes a VAT-shaped literal — update or remove this test',
    ).toBeGreaterThan(0);
    for (const literal of literals) {
      expect(literal).toBe(VAT_RATE);
    }
  });
});
