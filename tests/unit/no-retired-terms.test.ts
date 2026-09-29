import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * The wording round retired five terms from the interface (round 2b item 10ו,
 * 2026-09-29), the same in the mobile app and the Admin web:
 *
 *   * "דרג" — the catalog stores a work's letter and quota hours; on screen it
 *     is "עבודה מהמחירון" and "זמן משוער לפי המחירון", never a tier.
 *   * "מכסה" (and the construct "מכסת") — the month's hours are the plan's:
 *     "שעות במסלול".
 *   * "חריגת זמן" — a request for more time is "בקשה לזמן נוסף".
 *   * "שיוך לתעריף" — choosing catalog work is "בחירת עבודה מהמחירון".
 *   * "צ'קליסט" — the lists are "בדיקות תחזוקה".
 *
 * One deliberate exception: the plan-upgrade family — לשדרג, משדרג, שדרוג —
 * shares letters with "דרג" and stays; the tier pattern refuses a דרג that
 * follows ש, which is exactly those verbs and nothing the tier noun produces
 * (הדרג, לדרג, מהדרג all keep their article or preposition before the ד).
 */

const ROOTS = ['apps/mobile-app/app', 'apps/mobile-app/src', 'apps/admin-web/src'];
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

const RETIRED: readonly { name: string; pattern: RegExp }[] = [
  { name: 'the tier ("דרג", allowing לשדרג/משדרג/שדרוג)', pattern: /(?<!ש)דרג/ },
  { name: 'the quota ("מכסה" and the construct "מכסת")', pattern: /מכס[הת]/ },
  { name: 'the overage ("חריגת זמן")', pattern: /חריגת זמן/ },
  { name: 'the tariff assignment ("שיוך לתעריף")', pattern: /שיוך לתעריף/ },
  { name: 'the anglicism ("צ\'קליסט")', pattern: /צ['׳]קליסט/ },
];

describe('the retired terms stay out of both applications', () => {
  for (const term of RETIRED) {
    it(`${term.name}: nowhere in a shipped source file`, () => {
      const offences: string[] = [];
      for (const root of ROOTS) {
        for (const file of walk(join(repoRoot, root))) {
          readFileSync(file, 'utf8')
            .split('\n')
            .forEach((text, index) => {
              if (term.pattern.test(text)) {
                offences.push(
                  `${file.slice(repoRoot.length).replaceAll('\\', '/')}:${String(index + 1)} ${text.trim().slice(0, 80)}`,
                );
              }
            });
        }
      }
      expect(offences, offences.join('\n')).toEqual([]);
    });
  }

  it('recognises every retired term', () => {
    const matches = (text: string) => RETIRED.some((term) => term.pattern.test(text));
    for (const banned of [
      'דרג (הערכה)',
      'לא שויך דרג',
      'שיוך לדרג במחירון',
      'הדרג הוא הערכה',
      'מכסה חודשית',
      'מכסת השעות · ספטמבר',
      'נגרע מהמכסה',
      'דיווח חריגת זמן',
      'אישורי חריגת זמן',
      'שיוך לתעריף',
      "מילוי צ'קליסט",
      'מילוי צ׳קליסט',
    ]) {
      expect(matches(banned), banned).toBe(true);
    }
  });

  it('lets the plan-upgrade family and the new wording through', () => {
    const matches = (text: string) => RETIRED.some((term) => term.pattern.test(text));
    for (const allowed of [
      'לא ניתן להוריד מסלול. ניתן לשדרג או להקפיא.',
      'שינוי מסלול הוא שדרוג בלבד.',
      'הלקוח משדרג את המסלול',
      'זמן משוער לפי המחירון: 30 דק׳',
      'שעות במסלול החודש',
      'בקשה לזמן נוסף',
      'בחירת עבודה מהמחירון',
      'בדיקות תחזוקה',
    ]) {
      expect(matches(allowed), allowed).toBe(false);
    }
  });
});
