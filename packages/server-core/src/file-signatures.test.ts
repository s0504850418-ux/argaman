import { describe, expect, it } from 'vitest';

import { matchesDeclaredMimeType } from './file-signatures.ts';

/**
 * PRE_IMPLEMENTATION_CHECKLIST.md section 8 promises "real MIME-type
 * inspection (not extension-only)." Before this file, nothing did that —
 * found by the 2026-09-27 frozen-docs audit (see `routes/attachments.ts`'s
 * confirm route for where this actually gets called).
 */

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const WEBP = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);
// A minimal ISO-BMFF box: 4-byte size, "ftyp", then the major brand "heic".
const HEIC = new Uint8Array([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63,
]);
const NOT_A_REAL_FILE = new Uint8Array([0x00, 0x01, 0x02, 0x03]);

describe('matchesDeclaredMimeType', () => {
  it.each([
    ['image/jpeg', JPEG],
    ['image/png', PNG],
    ['image/webp', WEBP],
    ['application/pdf', PDF],
    ['image/heic', HEIC],
  ] as const)('accepts real %s bytes', (mimeType, bytes) => {
    expect(matchesDeclaredMimeType(bytes, mimeType)).toBe(true);
  });

  it.each([
    ['image/jpeg', PNG],
    ['image/png', JPEG],
    ['image/webp', PDF],
    ['application/pdf', WEBP],
    ['image/heic', JPEG],
  ] as const)('rejects %s declared over the wrong bytes', (mimeType, bytes) => {
    expect(matchesDeclaredMimeType(bytes, mimeType)).toBe(false);
  });

  it('rejects a declared type over bytes that are not a real file of any kind', () => {
    expect(matchesDeclaredMimeType(NOT_A_REAL_FILE, 'image/jpeg')).toBe(false);
  });

  it('rejects an empty object', () => {
    expect(matchesDeclaredMimeType(new Uint8Array(0), 'image/jpeg')).toBe(false);
  });

  it('rejects a declared type outside the five this API accepts', () => {
    expect(matchesDeclaredMimeType(JPEG, 'application/x-msdownload')).toBe(false);
  });
});
