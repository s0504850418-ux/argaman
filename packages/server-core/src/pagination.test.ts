import { describe, expect, it } from 'vitest';

import { decodeCursor, encodeCursor } from './pagination.ts';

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
