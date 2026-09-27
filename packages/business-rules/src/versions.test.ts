import { describe, expect, it } from 'vitest';

import type { IsoDate } from '@argaman/shared-types';

import {
  isInEffectDuring,
  isInEffectOn,
  nextVersionAfter,
  periodOfRow,
  versionForMonth,
  versionInEffectAt,
  versionInEffectOn,
  versionStatusOn,
} from './versions.ts';

/**
 * The one rule for "which version is in effect" (release-gates round,
 * 2026-09-27), on the case Staging holds: "מאפיית הבוקר — טלביה" has 3,200 a
 * month (4 visits x 3 h) from 01.03.2026 to 01.10.2026, and 2,400 (4 x 2 h)
 * from 01.10.2026, open-ended. On 27.09 the old one is in effect and the new
 * one is the open-ended row — the row the site card used to call "current".
 */

interface Row {
  id: string;
  monthly_price: string;
  valid_from: string;
  valid_to: string | null;
}

const OLD: Row = {
  id: 'old',
  monthly_price: '3200.00',
  valid_from: '2026-03-01',
  valid_to: '2026-10-01',
};
const NEW: Row = { id: 'new', monthly_price: '2400.00', valid_from: '2026-10-01', valid_to: null };
// Newest first, as every endpoint lists them.
const VERSIONS: readonly Row[] = [NEW, OLD];

const date = (value: string) => value as IsoDate;

describe('the version in effect on a business date', () => {
  it('is the old version on 27.09, although the new one is the open-ended row', () => {
    expect(versionInEffectOn(VERSIONS, date('2026-09-27'), periodOfRow)?.id).toBe('old');
  });

  it('is still the old version on the last day before valid_to (valid_to - 1 day)', () => {
    expect(versionInEffectOn(VERSIONS, date('2026-09-30'), periodOfRow)?.id).toBe('old');
  });

  it("is the new version on the new version's valid_from: valid_to is exclusive", () => {
    expect(versionInEffectOn(VERSIONS, date('2026-10-01'), periodOfRow)?.id).toBe('new');
  });

  it('is the first version on its own first day, and none the day before', () => {
    expect(versionInEffectOn(VERSIONS, date('2026-03-01'), periodOfRow)?.id).toBe('old');
    expect(versionInEffectOn(VERSIONS, date('2026-02-28'), periodOfRow)).toBeNull();
  });

  it('does not depend on the order the rows arrive in', () => {
    expect(versionInEffectOn([OLD, NEW], date('2026-09-30'), periodOfRow)?.id).toBe('old');
    expect(versionInEffectOn([OLD, NEW], date('2026-10-01'), periodOfRow)?.id).toBe('new');
  });

  it('keeps an open-ended version in effect with no end', () => {
    expect(versionInEffectOn(VERSIONS, date('2099-12-31'), periodOfRow)?.id).toBe('new');
  });
});

describe('the version in effect at an instant — by the Israeli date, never the UTC one', () => {
  // Israel is on summer time (UTC+3) until late October 2026.
  it('2026-09-30T20:59:59Z is 23:59:59 on the 30th in Israel: the old version', () => {
    expect(versionInEffectAt(VERSIONS, new Date('2026-09-30T20:59:59Z'), periodOfRow)?.id).toBe(
      'old',
    );
  });

  it('2026-09-30T21:00:00Z is midnight on 1 October in Israel: the new version', () => {
    // The UTC date is still the 30th. Asking by it would keep the old terms
    // for three more hours.
    expect(versionInEffectAt(VERSIONS, new Date('2026-09-30T21:00:00Z'), periodOfRow)?.id).toBe(
      'new',
    );
  });

  it('an SOS at 23:30 on 30.09 (20:30Z) is under the old version, at 00:30 on 1.10 (21:30Z) the new', () => {
    expect(versionInEffectAt(VERSIONS, new Date('2026-09-30T20:30:00Z'), periodOfRow)?.id).toBe(
      'old',
    );
    expect(versionInEffectAt(VERSIONS, new Date('2026-09-30T21:30:00Z'), periodOfRow)?.id).toBe(
      'new',
    );
  });
});

describe('the status a screen shows beside each version', () => {
  it('on 27.09: the old one in effect, the new one upcoming', () => {
    expect(versionStatusOn(periodOfRow(OLD), '2026-09-27')).toBe('in_effect');
    expect(versionStatusOn(periodOfRow(NEW), '2026-09-27')).toBe('upcoming');
  });

  it('on 30.09 still the same, and on 01.10 the old one has ended', () => {
    expect(versionStatusOn(periodOfRow(OLD), '2026-09-30')).toBe('in_effect');
    expect(versionStatusOn(periodOfRow(NEW), '2026-09-30')).toBe('upcoming');
    expect(versionStatusOn(periodOfRow(OLD), '2026-10-01')).toBe('ended');
    expect(versionStatusOn(periodOfRow(NEW), '2026-10-01')).toBe('in_effect');
  });

  it('agrees with isInEffectOn on every day around the boundary', () => {
    for (const day of ['2026-02-28', '2026-03-01', '2026-09-30', '2026-10-01', '2026-10-02']) {
      for (const row of VERSIONS) {
        expect(versionStatusOn(periodOfRow(row), day) === 'in_effect').toBe(
          isInEffectOn(periodOfRow(row), day),
        );
      }
    }
  });
});

describe('the upcoming version', () => {
  it('is announced before it starts', () => {
    expect(nextVersionAfter(VERSIONS, date('2026-09-27'), periodOfRow)?.id).toBe('new');
    expect(nextVersionAfter(VERSIONS, date('2026-09-30'), periodOfRow)?.id).toBe('new');
  });

  it('is gone once it is in effect', () => {
    expect(nextVersionAfter(VERSIONS, date('2026-10-01'), periodOfRow)).toBeNull();
  });

  it('is the nearest one when two are scheduled', () => {
    const later: Row = { ...NEW, id: 'later', valid_from: '2026-11-01' };
    const chain = [later, { ...NEW, valid_to: '2026-11-01' }, OLD];
    expect(nextVersionAfter(chain, date('2026-09-27'), periodOfRow)?.id).toBe('new');
  });
});

describe('the version that governs a month (DECISIONS.md §2 and §40)', () => {
  it('September at the old terms, October at the new', () => {
    expect(versionForMonth(VERSIONS, date('2026-09-17'), periodOfRow)?.id).toBe('old');
    expect(versionForMonth(VERSIONS, date('2026-10-31'), periodOfRow)?.id).toBe('new');
  });

  it('a version starting on the 15th governs from the next month, not the one it starts in', () => {
    const until15: Row = { ...OLD, valid_to: '2026-09-15' };
    const from15: Row = { ...NEW, valid_from: '2026-09-15' };
    const chain = [from15, until15];
    expect(versionForMonth(chain, date('2026-09-20'), periodOfRow)?.id).toBe('old');
    expect(versionForMonth(chain, date('2026-10-01'), periodOfRow)?.id).toBe('new');
  });

  it('a month that started with no version has none, even if one starts during it', () => {
    // Staging's "משרדי אא": its first plan starts on 30.09.2026.
    const first: Row = {
      id: 'first',
      monthly_price: '4400.00',
      valid_from: '2026-09-30',
      valid_to: null,
    };
    expect(versionForMonth([first], date('2026-09-30'), periodOfRow)).toBeNull();
    expect(versionForMonth([first], date('2026-10-01'), periodOfRow)?.id).toBe('first');
  });
});

describe('the rule asked of a range of days', () => {
  it('holds a version that is in effect on any day of the range', () => {
    expect(isInEffectDuring(periodOfRow(OLD), '2026-09-01', '2026-09-30')).toBe(true);
    expect(isInEffectDuring(periodOfRow(NEW), '2026-09-01', '2026-09-30')).toBe(false);
    expect(isInEffectDuring(periodOfRow(NEW), '2026-09-01', '2026-10-01')).toBe(true);
    expect(isInEffectDuring(periodOfRow(OLD), '2026-10-01', '2026-10-31')).toBe(false);
  });

  it('is the same as asking each day', () => {
    const days = ['2026-09-29', '2026-09-30', '2026-10-01', '2026-10-02'];
    for (const row of VERSIONS) {
      for (let i = 0; i < days.length; i += 1) {
        for (let j = i; j < days.length; j += 1) {
          const anyDay = days.slice(i, j + 1).some((day) => isInEffectOn(periodOfRow(row), day));
          expect(isInEffectDuring(periodOfRow(row), days[i]!, days[j]!)).toBe(anyDay);
        }
      }
    }
  });
});
