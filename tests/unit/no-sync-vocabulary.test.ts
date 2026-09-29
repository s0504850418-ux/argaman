import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * The word "סנכרון" left the technician's interface (round 2b item 3,
 * 2026-09-29): the owner's technicians never called anything a sync. The
 * screen is "עבודה שממתינה לשליחה", the button "שליחה עכשיו", the suffix
 * "ממתין לשליחה" — work is sent, not synchronised.
 *
 * This holds the whole mobile application to it, in every inflection of the
 * root — סנכרון, מסנכרן, לסנכרן, סונכרן, סונכרנה, מסונכרן — which all carry
 * the letter run סנכר (or סונכר with the passive vav). English identifiers
 * (sync, SyncBanner, syncNow) are not Hebrew and cannot match.
 */

const ROOTS = ['apps/mobile-app/app', 'apps/mobile-app/src'];
const EXTENSIONS = new Set(['.ts', '.tsx']);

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

/** Every Hebrew inflection of the root: the run סנכר, with or without the passive vav. */
const SYNC_ROOT = /סו?נכר/;

describe('the Hebrew sync vocabulary stays out of the mobile app', () => {
  it('finds no inflection of the root in any shipped source file', () => {
    const offences: string[] = [];
    for (const root of ROOTS) {
      for (const file of walk(join(repoRoot, root))) {
        readFileSync(file, 'utf8')
          .split('\n')
          .forEach((text, index) => {
            if (SYNC_ROOT.test(text)) {
              offences.push(
                `${file.slice(repoRoot.length).replaceAll('\\', '/')}:${String(index + 1)} ${text.trim().slice(0, 80)}`,
              );
            }
          });
      }
    }
    expect(offences, offences.join('\n')).toEqual([]);
  });

  it('recognises every inflection it guards against, and only Hebrew ones', () => {
    for (const banned of [
      'מצב סנכרון',
      'מסנכרן…',
      'הסנכרון נכשל',
      'ממתין לסנכרון',
      'הכול מסונכרן',
      'עבודה שלא סונכרנה',
      'פעולות שטרם סונכרנו',
      'סנכרנו לפני יציאה',
    ]) {
      expect(SYNC_ROOT.test(banned), banned).toBe(true);
    }
    for (const allowed of [
      'עבודה שממתינה לשליחה',
      'שליחה עכשיו',
      'הכול נשלח. אין פריטים ממתינים.',
      'await syncNow(); // SyncBanner',
      'סנדוויץ׳ נכרך היטב',
    ]) {
      expect(SYNC_ROOT.test(allowed), allowed).toBe(false);
    }
  });
});
