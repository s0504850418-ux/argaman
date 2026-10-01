import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * The owner's glossary (fix run 2026-10-01, finding 17):
 *
 *  - "קריאה" is an EMERGENCY call, and nothing else.
 *  - A thing that needs repair and joins the next visit is a "תקלה".
 *  - "ביקור" stays the scheduled visit.
 *
 * This test holds the explicit list of interface strings that were replaced,
 * not a blanket ban on the word: SOS screens keep "קריאה" on purpose
 * ("לקיחת הקריאה", "מצב הקריאה"), "קריאה בלבד" keeps meaning read-only,
 * and "קריאת הקובץ" keeps being the act of reading a file. Each phrase
 * below named a ticket somewhere in the interface and must not return.
 */

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

const REPLACED: readonly string[] = [
  // notifications, audit vocabulary, queue descriptions
  'נפתחה קריאה חדשה',
  'שינוי סטטוס קריאה',
  'עדכון בקריאה',
  "tickets: 'קריאה'",
  'קריאות וביקורים',
  'קריאות שירות',
  // forms and actions
  'נושא הקריאה',
  'פתיחת קריאה על שם',
  "'פתיחת קריאה'",
  '"פתיחת קריאה"',
  'פתיחת קריאה חדשה',
  'ביטול הקריאה',
  'backLabel="חזרה לקריאות"',
  'שיוך קריאה לביקור',
  'לבטל קריאה',
  'לסגור קריאה',
  'קריאה חייבת להיות משויכת',
  'תשויך הקריאה',
  'הקריאה תשויך לביקור',
  'הקריאה מצטרפת לביקור',
  'מדוע הקריאה לא הושלמה',
  'אי-השלמת הקריאה',
  'קריאות שהוקצו לך',
  // lists, empty states, screens
  'הקריאות שלי',
  'הקריאות האחרונות',
  'עדיין לא נפתחו קריאות',
  'הקריאות של הסניף',
  'הקריאות שטופלו בביקור',
  'אין קריאות משויכות',
  'לא היו קריאות משויכות',
  'אין קריאות להצגה',
  'אין קריאות פתוחות',
  'אין קריאות שעונות',
  'הקריאות לא נטענו',
  'קריאות ללא תוצאה',
  'כל הקריאות נסגרו',
  'כל הקריאות במערכת',
  'הקריאה לא נמצאה',
  'הקריאה לא הושלמה',
  'הקריאה הושלמה',
  'פרטי קריאה',
  'חיפוש לקוח, סניף, קריאה',
  'ביקורים או קריאות כלל',
];

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry.startsWith('.')) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      yield* walk(full);
      continue;
    }
    if (entry.endsWith('.ts') || entry.endsWith('.tsx')) yield full;
  }
}

function relative(file: string): string {
  return file.slice(repoRoot.length).replaceAll('\\', '/').replace(/^\//, '');
}

describe('a ticket is a "תקלה"; "קריאה" names only an emergency', () => {
  it('none of the replaced strings returns anywhere in the interface source', () => {
    const offences: string[] = [];
    let scanned = 0;
    for (const root of ['apps', 'packages']) {
      for (const file of walk(join(repoRoot, root))) {
        const text = readFileSync(file, 'utf8');
        scanned += 1;
        for (const phrase of REPLACED) {
          if (text.includes(phrase)) {
            offences.push(`${relative(file)}: "${phrase}"`);
          }
        }
      }
    }
    // The walker really read the tree; an empty scan would pass by accident.
    expect(scanned).toBeGreaterThan(400);
    expect(offences, `replaced wording returned:\n${offences.join('\n')}`).toEqual([]);
  });
});
