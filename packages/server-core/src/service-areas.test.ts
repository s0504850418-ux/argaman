import { describe, expect, it } from 'vitest';

import { normaliseServiceArea, serviceAreaKey } from '@argaman/shared-validation';

import { groupServiceAreas, serviceAreaIndex } from './service-areas.ts';

/**
 * One spelling per area — the owner's "ירושלים", "י-ם" and "ירושלים " as
 * three areas, taken apart (owner instruction, part E, 2026-09-27). The
 * database half, that every write goes through this, is in
 * tests/integration/service-areas.test.ts.
 */

describe('normaliseServiceArea', () => {
  it('trims and collapses inner whitespace, tabs and no-break spaces included', () => {
    expect(normaliseServiceArea('  ירושלים ')).toBe('ירושלים');
    expect(normaliseServiceArea('רמת \t  גן')).toBe('רמת גן');
    expect(normaliseServiceArea('תל אביב')).toBe('תל אביב');
  });

  it('reads blank and absent as no area', () => {
    expect(normaliseServiceArea('   ')).toBeNull();
    expect(normaliseServiceArea('')).toBeNull();
    expect(normaliseServiceArea(null)).toBeNull();
    expect(normaliseServiceArea(undefined)).toBeNull();
  });
});

describe('serviceAreaKey', () => {
  it('matches spellings that differ only in case and spacing', () => {
    expect(serviceAreaKey('Tel Aviv')).toBe(serviceAreaKey('tel  aviv'));
    expect(serviceAreaKey('רמת גן')).toBe(serviceAreaKey('רמתגן'));
  });

  it('does not pretend an abbreviation is the same area', () => {
    // "י-ם" is prevented by the person seeing the list, not by guessing here.
    expect(serviceAreaKey('י-ם')).not.toBe(serviceAreaKey('ירושלים'));
  });
});

describe('groupServiceAreas', () => {
  it('gives one entry per area, spelled the way most records spell it', () => {
    const areas = groupServiceAreas([
      { area: 'ירושלים', uses: 5 },
      { area: 'ירושלים ', uses: 2 },
      { area: 'tel aviv', uses: 1 },
      { area: 'Tel Aviv', uses: 3 },
      { area: 'חיפה', uses: 1 },
      { area: '   ', uses: 4 },
    ]);
    expect(areas).toHaveLength(3);
    expect(areas).toContain('ירושלים');
    expect(areas).toContain('Tel Aviv');
    expect(areas).toContain('חיפה');
  });

  it('counts the untidy variants of a spelling towards that spelling', () => {
    // Two records say "רמת גן " and one "Ramat Gan": the tidy "רמת גן" has two.
    expect(
      groupServiceAreas([
        { area: 'רמת גן ', uses: 1 },
        { area: 'רמת  גן', uses: 1 },
        { area: 'רמתגן', uses: 1 },
      ]),
    ).toEqual(['רמת גן']);
  });

  it('breaks a tie the same way whatever order the rows arrive in', () => {
    const one = groupServiceAreas([
      { area: 'north', uses: 1 },
      { area: 'North', uses: 1 },
    ]);
    const other = groupServiceAreas([
      { area: 'North', uses: 1 },
      { area: 'north', uses: 1 },
    ]);
    expect(one).toEqual(other);
  });

  it('answers in alphabetical order', () => {
    expect(
      groupServiceAreas([
        { area: 'ירושלים', uses: 1 },
        { area: 'אשדוד', uses: 1 },
        { area: 'חיפה', uses: 1 },
      ]),
    ).toEqual(['אשדוד', 'חיפה', 'ירושלים']);
  });
});

describe('serviceAreaIndex', () => {
  it('stores the spelling already in use', () => {
    const index = serviceAreaIndex(['ירושלים', 'Tel Aviv']);
    expect(index.resolve('ירושלים ')).toBe('ירושלים');
    expect(index.resolve('  tel   aviv')).toBe('Tel Aviv');
  });

  it('keeps a new area as typed, tidied, and remembers it for the next row', () => {
    const index = serviceAreaIndex(['ירושלים']);
    expect(index.resolve(' באר  שבע ')).toBe('באר שבע');
    expect(index.resolve('באר שבע  ')).toBe('באר שבע');
  });

  it('leaves no area as no area', () => {
    expect(serviceAreaIndex(['ירושלים']).resolve('  ')).toBeNull();
    expect(serviceAreaIndex([]).resolve(null)).toBeNull();
  });
});
