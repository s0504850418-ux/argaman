import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * No screen writes a colour or a type size of its own (owner instruction,
 * 2026-09-28, part A item 4).
 *
 * The design language lives in @argaman/design-tokens and nowhere else. A
 * hex colour, an rgb()/rgba() colour, a hard-coded fontSize or an arbitrary
 * Tailwind size (text-[15px]) inside apps/** or packages/mobile-core/** is a
 * screen that would have to be repainted twice, which is exactly what the
 * tokens package exists to prevent. The allow-list is the tokens package
 * itself — which these directories do not contain — so there is nothing to
 * exempt here by name.
 */

const ROOTS = [
  'apps/admin-web/src',
  'apps/mobile-app/app',
  'apps/mobile-app/src',
  'packages/mobile-core/src',
];

const EXTENSIONS = new Set(['.ts', '.tsx', '.css']);

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      yield* walk(full);
      continue;
    }
    const dot = entry.lastIndexOf('.');
    if (dot === -1) continue;
    if (!EXTENSIONS.has(entry.slice(dot))) continue;
    yield full;
  }
}

interface Offence {
  file: string;
  line: number;
  text: string;
}

const RULES: readonly { name: string; pattern: RegExp }[] = [
  { name: 'hex colour', pattern: /#[0-9a-fA-F]{3,8}\b/ },
  { name: 'rgb()/rgba() colour', pattern: /\brgba?\(/ },
  { name: 'hard-coded fontSize', pattern: /fontSize:\s*\d/ },
  { name: 'arbitrary Tailwind text size', pattern: /\btext-\[\d/ },
  { name: 'arbitrary Tailwind colour', pattern: /\b(?:bg|text|border|ring|from|to|via)-\[#/ },
];

function offences(): Map<string, Offence[]> {
  const found = new Map<string, Offence[]>();
  for (const root of ROOTS) {
    for (const file of walk(join(repoRoot, root))) {
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((text, index) => {
        for (const rule of RULES) {
          if (rule.pattern.test(text)) {
            const list = found.get(rule.name) ?? [];
            list.push({
              file: file.slice(repoRoot.length).replaceAll('\\', '/'),
              line: index + 1,
              text: text.trim().slice(0, 120),
            });
            found.set(rule.name, list);
          }
        }
      });
    }
  }
  return found;
}

describe('no hard-coded design values outside @argaman/design-tokens', () => {
  const found = offences();

  for (const rule of RULES) {
    it(`${rule.name}: none in apps/** or packages/mobile-core/**`, () => {
      const list = found.get(rule.name) ?? [];
      const report = list.map((o) => `${o.file}:${String(o.line)}  ${o.text}`).join('\n');
      expect(list, `\n${report}\n`).toEqual([]);
    });
  }
});
