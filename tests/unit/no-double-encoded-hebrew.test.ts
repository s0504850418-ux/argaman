import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Hebrew written twice through the wrong encoding.
 *
 * The design round of 2026-09-28 saved `apps/admin-web/src/components/ui.tsx`
 * after reading its UTF-8 bytes as Windows-1255, so "חזרה" reached Staging
 * as "׳—׳–׳¨׳”", "טוען…" as "׳˜׳•׳¢׳ג€¦", and every "—" in a comment as
 * "ג€”". Nothing failed: the text was still valid UTF-8, just not Hebrew.
 * Found and reversed in round 2a (2026-09-29).
 *
 * The signature is unambiguous. Every Hebrew letter is two bytes in UTF-8
 * starting 0xD7, which Windows-1255 reads as "׳" (the geresh); so a
 * double-encoded word is a geresh before every letter — two such pairs in a
 * row never happen in real Hebrew — and a double-encoded dash or ellipsis is
 * "ג€". Every source file the applications and packages ship is held to it.
 */

const ROOTS = ['apps/admin-web/src', 'apps/mobile-app/app', 'apps/mobile-app/src', 'packages'];
const EXTENSIONS = new Set(['.ts', '.tsx', '.css', '.mjs', '.json']);

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry.startsWith('.')) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      yield* walk(full);
      continue;
    }
    const dot = entry.lastIndexOf('.');
    if (dot !== -1 && EXTENSIONS.has(entry.slice(dot))) yield full;
  }
}

/** Two geresh-led pairs in a row, or the mangled em dash / ellipsis. */
const DOUBLE_ENCODED = /(?:׳[\u0080-ÿא-ת‐-™]){2}|ג€/;

describe('no Hebrew double-encoded through Windows-1255', () => {
  it('finds none in any shipped source file', () => {
    const offences: string[] = [];
    for (const root of ROOTS) {
      for (const file of walk(join(repoRoot, root))) {
        readFileSync(file, 'utf8')
          .split('\n')
          .forEach((text, index) => {
            if (DOUBLE_ENCODED.test(text)) {
              offences.push(
                `${file.slice(repoRoot.length).replaceAll('\\', '/')}:${String(index + 1)} ${text.trim().slice(0, 80)}`,
              );
            }
          });
      }
    }
    expect(offences, offences.join('\n')).toEqual([]);
  });

  it('recognises the damage it guards against', () => {
    expect(DOUBLE_ENCODED.test('׳—׳–׳¨׳”')).toBe(true);
    expect(DOUBLE_ENCODED.test('ג€”')).toBe(true);
    expect(DOUBLE_ENCODED.test('חזרה — טוען…')).toBe(false);
    expect(DOUBLE_ENCODED.test('צ׳יפס, ג׳ 5')).toBe(false);
  });
});
