import { describe, expect, it } from 'vitest';

import { decodeCursor, decodeInstantCursor, encodeCursor } from './pagination.ts';

describe('cursor encoding', () => {
  it('carries a Hebrew sort key and gives it back unchanged', () => {
    const cursor = encodeCursor(
      'מלון חוף התכלת - סניף בת ים',
      'de000002-0000-4000-8000-000000000005',
    );
    expect(decodeCursor(cursor, 2)).toEqual([
      'מלון חוף התכלת - סניף בת ים',
      'de000002-0000-4000-8000-000000000005',
    ]);
  });

  it('still reads a cursor issued before the change: ASCII is the same bytes', () => {
    const before = btoa(['2026-09-27T08:00:00.000Z', 'abc'].join('\u0001'));
    expect(decodeCursor(before, 2)).toEqual(['2026-09-27T08:00:00.000Z', 'abc']);
    expect(encodeCursor('2026-09-27T08:00:00.000Z', 'abc')).toBe(before);
  });

  it('reads garbage as no cursor rather than failing', () => {
    expect(decodeCursor('not base64 at all!', 1)).toBeNull();
    expect(decodeCursor(btoa('ÿþ'), 1)).toBeNull();
  });
});

describe('the newest-first cursor', () => {
  const ID = 'de000002-0000-4000-8000-000000000005';

  it('carries the instant at full precision and the id', () => {
    const cursor = encodeCursor('2026-09-01T10:00:00.123456Z', ID);
    expect(decodeInstantCursor(cursor)).toEqual({ instant: '2026-09-01T10:00:00.123456Z', id: ID });
  });

  it('still reads a cursor issued before 2026-09-27, which held the instant alone', () => {
    const before = encodeCursor('2026-09-01T10:00:00.123Z');
    expect(decodeInstantCursor(before)).toEqual({
      instant: '2026-09-01T10:00:00.123Z',
      id: 'ffffffff-ffff-ffff-ffff-ffffffffffff',
    });
  });

  it('reads anything that would reach Postgres as a failing cast as no cursor', () => {
    expect(decodeInstantCursor(encodeCursor('garbage'))).toBeNull();
    expect(decodeInstantCursor(encodeCursor('2026-09-01T10:00:00Z', 'not-a-uuid'))).toBeNull();
    expect(decodeInstantCursor(encodeCursor('yesterday', ID))).toBeNull();
    expect(decodeInstantCursor('not base64 at all!')).toBeNull();
    expect(decodeInstantCursor(null)).toBeNull();
  });
});
