import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * The system's date and time picker stays out of the app (round 2c
 * principle 11): every date and hour is chosen in the app's own light
 * bottom sheet — Hebrew, right to left, the tokens' colours — implemented
 * once in packages/mobile-core/src/date-picker.tsx. Screens reach it only
 * through `DateField` / `TimeField` / the sheets, never by importing
 * `@react-native-community/datetimepicker` themselves.
 *
 * The one file allowed to name the module is the picker's own, and today
 * even it does not: the sheet is drawn with plain views. The allowance
 * exists so a future platform quirk can be patched in one place without
 * rewriting this test.
 */

const ROOTS = ['apps/mobile-app/app', 'apps/mobile-app/src', 'packages/mobile-core/src'];
const ALLOWED = new Set(['packages/mobile-core/src/date-picker.tsx']);
const EXTENSIONS = new Set(['.ts', '.tsx']);
const MODULE = '@react-native-community/datetimepicker';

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

describe("the system's date picker stays out of the app", () => {
  it('is imported nowhere outside the shared picker component', () => {
    const offences: string[] = [];
    for (const root of ROOTS) {
      for (const file of walk(join(repoRoot, root))) {
        const path = file.slice(repoRoot.length).replaceAll('\\', '/');
        if (ALLOWED.has(path)) continue;
        const text = readFileSync(file, 'utf8');
        text.split('\n').forEach((line, index) => {
          if (line.includes(MODULE)) offences.push(`${path}:${String(index + 1)} ${line.trim()}`);
        });
      }
    }
    expect(offences, offences.join('\n')).toEqual([]);
  });

  it('keeps the shared fields in the picker file, so the allowance means something', () => {
    const picker = readFileSync(join(repoRoot, 'packages/mobile-core/src/date-picker.tsx'), 'utf8');
    expect(picker).toContain('export function DateField');
    expect(picker).toContain('export function TimeField');
    expect(picker).toContain('export function DatePickerSheet');
    expect(picker).toContain('export function TimePickerSheet');
    // The Hebrew, Sunday-first week and the action-named buttons.
    expect(picker).toContain('HEBREW_WEEKDAYS');
    expect(picker).toContain('בחירת התאריך');
    expect(picker).toContain('בחירת השעה');
  });
});
