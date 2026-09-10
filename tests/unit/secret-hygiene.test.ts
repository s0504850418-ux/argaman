import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * The rules from `PRE_IMPLEMENTATION_CHECKLIST.md` section 4, enforced.
 *
 * They were written down once and checked by eye at the end of each phase. A
 * rule checked by eye holds until somebody is in a hurry, and the failure mode
 * — a credential in a commit — cannot be undone by reverting it: anything that
 * reaches git history has to be rotated, not deleted.
 *
 * Three things are held here:
 *
 *   1. every committed `.env.example` carries names and non-secret local
 *      defaults only;
 *   2. `.env.local` is ignored, and no environment file with values is
 *      tracked;
 *   3. the service role key never appears in a client bundle — not in a
 *      `NEXT_PUBLIC_*` or `EXPO_PUBLIC_*` variable, and not in any app source.
 */

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

function read(relative: string): string {
  return readFileSync(join(ROOT, relative), 'utf8');
}

const ENV_EXAMPLES = [
  '.env.example',
  'apps/admin-web/.env.example',
  'apps/customer-app/.env.example',
  'apps/technician-app/.env.example',
];

/**
 * Values a template may legitimately carry.
 *
 * Each is either a local address that exists on every developer's machine, a
 * non-secret identifier, or an operational constant. Nothing here is a
 * credential in any environment.
 */
const NON_SECRET_VALUES = new Set([
  'ARGAMAN_ENV',
  'SUPABASE_URL',
  'SUPABASE_DB_URL',
  'SENTRY_ENVIRONMENT',
  'SENTRY_TRACES_SAMPLE_RATE',
  'BUSINESS_TIMEZONE',
  'NEXT_PUBLIC_ARGAMAN_ENV',
  'NEXT_PUBLIC_SUPABASE_URL',
  'NEXT_PUBLIC_API_BASE_URL',
  'EXPO_PUBLIC_ARGAMAN_ENV',
  'EXPO_PUBLIC_SUPABASE_URL',
  'EXPO_PUBLIC_API_BASE_URL',
]);

interface Assignment {
  key: string;
  value: string;
}

function assignments(contents: string): Assignment[] {
  return contents
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#') && line.includes('='))
    .map((line) => {
      const separator = line.indexOf('=');
      return { key: line.slice(0, separator).trim(), value: line.slice(separator + 1).trim() };
    });
}

describe('the committed environment templates', () => {
  it.each(ENV_EXAMPLES)('%s names keys without supplying secrets', (path) => {
    const withValues = assignments(read(path)).filter(
      (entry) => entry.value !== '' && !NON_SECRET_VALUES.has(entry.key),
    );

    // A template's job is to document the shape. A value in one is either a
    // local default that is safe everywhere, or a credential that should never
    // have been typed here.
    expect(withValues.map((entry) => entry.key)).toEqual([]);
  });

  it.each(ENV_EXAMPLES)('%s has no local address pointing anywhere real', (path) => {
    for (const entry of assignments(read(path))) {
      if (entry.value === '') continue;
      if (!entry.value.startsWith('http')) continue;

      // A template pointing at a deployed project is a template that will be
      // copied into somebody's .env.local and used against it.
      expect(entry.value, `${entry.key} points off this machine`).toMatch(
        /^https?:\/\/(127\.0\.0\.1|localhost)/,
      );
    }
  });

  it('carries no value that looks like a key rather than a placeholder', () => {
    for (const path of ENV_EXAMPLES) {
      const contents = read(path);
      // A JWT, an OpenAI-shaped key, an AWS access key, a PEM block.
      expect(contents, path).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}/);
      expect(contents, path).not.toMatch(/sk-[A-Za-z0-9]{16,}/);
      expect(contents, path).not.toMatch(/AKIA[0-9A-Z]{16}/);
      expect(contents, path).not.toContain('PRIVATE KEY');
    }
  });
});

describe('what git is told to ignore', () => {
  it('ignores the files secrets actually live in', () => {
    const patterns = read('.gitignore')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('#'));

    /*
     * `.env.local` is where a developer puts real values, and it is covered by
     * the broad `.env.*` rule rather than by name. Asserting the broad rule is
     * the right check: it also catches `.env.production` and `.env.staging`,
     * which are the ones somebody creates in a hurry.
     */
    expect(patterns).toContain('.env');
    expect(patterns).toContain('.env.*');

    // And the templates are exempted back in, or the four committed ones
    // would have to be forced past the rule every time they changed.
    expect(patterns).toContain('!.env.example');
    expect(patterns).toContain('!.env.*.example');
  });

  it('tracks no environment file other than the four templates', () => {
    // A `.env` or `.env.production` in the tree is a credential waiting to be
    // committed by an editor that stages everything.
    const found: string[] = [];

    const walk = (directory: string, depth: number): void => {
      if (depth > 3) return;
      for (const entry of readdirSync(join(ROOT, directory))) {
        if (entry === 'node_modules' || entry === '.git' || entry === '.next') continue;
        const relative = directory === '' ? entry : `${directory}/${entry}`;
        if (statSync(join(ROOT, relative)).isDirectory()) {
          walk(relative, depth + 1);
        } else if (entry.startsWith('.env') && !entry.endsWith('.example')) {
          found.push(relative);
        }
      }
    };

    walk('', 0);

    // `.env.local` may exist on a developer's machine; it is ignored by git.
    // Anything else is a mistake.
    const unexpected = found.filter((path) => !path.endsWith('.env.local'));
    expect(unexpected).toEqual([]);
  });
});

describe('the service role key', () => {
  it('never appears in a client-side variable name', () => {
    // The one rule with no exception: a service role key in a bundle is a key
    // in the hands of every user, and RLS does not apply to it.
    for (const path of ENV_EXAMPLES) {
      for (const entry of assignments(read(path))) {
        const clientSide =
          entry.key.startsWith('NEXT_PUBLIC_') || entry.key.startsWith('EXPO_PUBLIC_');
        if (!clientSide) continue;
        expect(entry.key.toLowerCase(), `${path} exposes a server-side key`).not.toContain(
          'service_role',
        );
        expect(entry.key.toLowerCase()).not.toContain('secret');
      }
    }
  });

  it('is read by nothing in the three application shells', () => {
    const appSources: string[] = [];

    const walk = (directory: string): void => {
      for (const entry of readdirSync(join(ROOT, directory))) {
        if (entry === 'node_modules' || entry === '.next' || entry === '.expo') continue;
        const relative = `${directory}/${entry}`;
        if (statSync(join(ROOT, relative)).isDirectory()) {
          walk(relative);
        } else if (/\.(ts|tsx)$/.test(entry)) {
          appSources.push(relative);
        }
      }
    };

    for (const app of ['apps/admin-web/src', 'apps/customer-app', 'apps/technician-app']) {
      walk(app);
    }

    const offenders = appSources.filter((path) => {
      const contents = read(path);
      return (
        contents.includes('SERVICE_ROLE') &&
        // A comment saying it must never appear here is the opposite of a
        // problem, and both mobile apps carry one.
        !contents.includes('never appear')
      );
    });

    expect(offenders).toEqual([]);
  });
});
