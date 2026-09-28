/**
 * Real, byte-level identification for the five upload types the API accepts.
 *
 * Until this file, `declared_mime_type` was exactly that — declared. A
 * client names one of the five values in `ALLOWED_UPLOAD_MIME_TYPES`
 * (`shared-validation/src/primitives.ts`), and the server took its word for
 * it: the only check was that string against the allowlist, never the
 * bytes. Found by the 2026-09-27 frozen-docs audit —
 * `PRE_IMPLEMENTATION_CHECKLIST.md` section 8 promises "real MIME-type
 * inspection (not extension-only)," and nothing implemented it.
 *
 * Plain TypeScript, no Node-only APIs (`Buffer`, etc.) — `@argaman/server-core`
 * runs under Deno in the Edge Function and under Node in the test suite, the
 * same constraint `storage.ts` documents for the port this feeds.
 */

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  if (bytes.length < signature.length) return false;
  return signature.every((byte, i) => bytes[i] === byte);
}

function matchesAscii(bytes: Uint8Array, offset: number, text: string): boolean {
  if (bytes.length < offset + text.length) return false;
  for (let i = 0; i < text.length; i += 1) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

/**
 * HEIC/HEIF has no fixed leading byte sequence — it is the ISO base media
 * file format (the same container QuickTime and MP4 use): a 4-byte box
 * size, then `ftyp`, then a 4-byte "major brand" that says which format the
 * box actually holds. This is the same check a real sniffer (libmagic,
 * Apple's own CoreServices) makes for this format.
 */
const HEIC_BRANDS = [
  'heic',
  'heix',
  'hevc',
  'hevx',
  'heim',
  'heis',
  'hevm',
  'hevs',
  'mif1',
  'msf1',
];

function isIsoBmffHeic(bytes: Uint8Array): boolean {
  if (bytes.length < 12 || !matchesAscii(bytes, 4, 'ftyp')) return false;
  const brand = String.fromCharCode(bytes[8]!, bytes[9]!, bytes[10]!, bytes[11]!);
  return HEIC_BRANDS.includes(brand);
}

/**
 * Whether the object's actual bytes look like the MIME type the client
 * declared for it. `false` for anything unrecognised, including a value
 * outside the five this API accepts — there is nothing to fall back to that
 * would still be a real check, so an unknown declared type never passes.
 */
export function matchesDeclaredMimeType(bytes: Uint8Array, declaredMimeType: string): boolean {
  switch (declaredMimeType) {
    case 'image/jpeg':
      return startsWith(bytes, [0xff, 0xd8, 0xff]);
    case 'image/png':
      return startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case 'image/webp':
      return startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && matchesAscii(bytes, 8, 'WEBP');
    case 'application/pdf':
      return startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d]); // "%PDF-"
    case 'image/heic':
      return isIsoBmffHeic(bytes);
    default:
      return false;
  }
}
