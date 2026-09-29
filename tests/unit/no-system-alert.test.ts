import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * The system's Alert.alert appears nowhere in the mobile application
 * (round 2b item 5; owner instruction, round 2a): a question is the app's own
 * ConfirmDialog, in the app's language and type, with buttons that name the
 * act; an error notice is an inline Note. `@argaman/mobile-core` is the home
 * of those windows, so the ban roots are the app's own directories.
 *
 * Two things are banned: the call itself, and importing `Alert` from
 * react-native at all — an import that exists will be called eventually.
 * `tests/unit/entity-screen-template.test.ts` holds the five staff screens to
 * the same rule by name; this one covers every file the app ships.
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

/** The call, not the phrase: a comment may still say "never Alert.alert". */
const ALERT_CALL = /Alert\.alert\(/;

/** `Alert` inside a react-native import's braces — not AlertCircle or TriangleAlert. */
function importsAlertFromReactNative(text: string): boolean {
  for (const match of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*'react-native'/g)) {
    const names = (match[1] ?? '').split(',').map((name) => name.trim());
    if (names.includes('Alert')) return true;
  }
  return false;
}

describe("the system's Alert.alert stays out of the mobile app", () => {
  it('is neither called nor imported in any shipped source file', () => {
    const offences: string[] = [];
    for (const root of ROOTS) {
      for (const file of walk(join(repoRoot, root))) {
        const text = readFileSync(file, 'utf8');
        const path = file.slice(repoRoot.length).replaceAll('\\', '/');
        text.split('\n').forEach((line, index) => {
          if (ALERT_CALL.test(line)) offences.push(`${path}:${String(index + 1)} ${line.trim()}`);
        });
        if (importsAlertFromReactNative(text)) offences.push(`${path} imports Alert`);
      }
    }
    expect(offences, offences.join('\n')).toEqual([]);
  });

  it('recognises what it guards against, and only that', () => {
    expect(ALERT_CALL.test("Alert.alert('יציאה', 'לצאת?');")).toBe(true);
    expect(ALERT_CALL.test('// the app never uses Alert.alert for questions')).toBe(false);

    expect(importsAlertFromReactNative("import { Alert, Text } from 'react-native';")).toBe(true);
    expect(importsAlertFromReactNative("import { Text, Alert } from 'react-native';")).toBe(true);
    expect(importsAlertFromReactNative("import { Text, View } from 'react-native';")).toBe(false);
    expect(
      importsAlertFromReactNative("import { TriangleAlert } from 'lucide-react-native';"),
    ).toBe(false);
  });
});
