import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * One "ניווט" everywhere (owner instruction, round 2a item 6, 2026-09-29).
 *
 * Pressing "ניווט" tries Waze and falls back to the phone's own chooser.
 * That behaviour lives in `packages/client-core/src/navigation-links.ts` and,
 * on the phone, `apps/mobile-app/src/lib/maps.ts`; a screen that writes a
 * maps address of its own — the day card linked to Google Maps until this
 * round — opens something else than every other screen does. So no screen
 * builds one: the patterns below may appear in the helper and nowhere else.
 */

const ROOTS = ['apps/admin-web/src', 'apps/mobile-app/app', 'apps/mobile-app/src'];
const EXTENSIONS = new Set(['.ts', '.tsx']);
const HELPER = 'apps/mobile-app/src/lib/maps.ts';

const HAND_BUILT = /maps\.google\.|google\.com\/maps|waze:\/\/|waze\.com\/ul|['"`]geo:|['"`]maps:/;

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      yield* walk(full);
      continue;
    }
    const dot = entry.lastIndexOf('.');
    if (dot !== -1 && EXTENSIONS.has(entry.slice(dot))) yield full;
  }
}

describe('navigation links', () => {
  it('are built by the shared helper, never by a screen', () => {
    const offences: string[] = [];
    for (const root of ROOTS) {
      for (const file of walk(join(repoRoot, root))) {
        const relative = file.slice(repoRoot.length).replaceAll('\\', '/');
        if (relative === HELPER) continue;
        readFileSync(file, 'utf8')
          .split('\n')
          .forEach((line, index) => {
            if (HAND_BUILT.test(line)) offences.push(`${relative}:${String(index + 1)}`);
          });
      }
    }

    expect(offences).toEqual([]);
  });
});
