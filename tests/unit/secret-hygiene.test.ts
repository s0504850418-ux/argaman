import { spawnSync } from 'node:child_process';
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

/**
 * For the two tests that read the whole tree. Their time is the disk's, not
 * the code's: 2.4 seconds with the files cached, 34 on a cold cache — and in a
 * full verify, after the lint, the typecheck and the database suites have
 * pushed the tree out of memory, the default five seconds failed the scan
 * twice in a row (round 2a, 2026-09-29) with no finding at all.
 */
const TREE_SCAN_TIMEOUT_MS = 120_000;

const ENV_EXAMPLES = [
  '.env.example',
  'apps/admin-web/.env.example',
  'apps/mobile-app/.env.example',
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

  it(
    'is read by nothing in the three application shells',
    () => {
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

      for (const app of ['apps/admin-web/src', 'apps/mobile-app']) {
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
    },
    TREE_SCAN_TIMEOUT_MS,
  );
});

/**
 * The scan of every tracked file and of history, `scripts/scan-secrets.mjs`.
 *
 * The cases above hold the files secrets are *supposed* to live in. These
 * hold everything else: a key pasted into a test, a connection string with a
 * password in a doc, a token in a workflow. CI runs the same script over the
 * whole history (`ci.yml`, job `secrets`); this file runs the detectors and
 * the tracked-tree scan, which need no history and so run everywhere.
 *
 * The samples are assembled at run time, piece by piece, so this file holds
 * none of them literally — otherwise the tree scan would find its own test
 * data, and an allow-list entry for this file would excuse a real key pasted
 * into it later.
 */
describe('the secret scan', () => {
  const SCANNER = join(ROOT, 'scripts', 'scan-secrets.mjs');

  interface Finding {
    line: number;
    type: string;
    severity: 'secret' | 'public' | 'allowed';
  }

  function scan(text: string): { findings: Finding[]; output: string; status: number | null } {
    const result = spawnSync(process.execPath, [SCANNER, '--stdin'], {
      input: text,
      encoding: 'utf8',
    });
    const findings = result.stdout
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as Finding);
    return { findings, output: result.stdout + result.stderr, status: result.status };
  }

  const base64Url = (value: unknown): string =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const jwt = (claims: Record<string, unknown>): string =>
    [base64Url({ alg: 'HS256', typ: 'JWT' }), base64Url(claims), 'q'.repeat(43)].join('.');
  const repeat = (unit: string, times: number): string => unit.repeat(times);

  const SAMPLES: [string, string, string, 'secret' | 'public'][] = [
    [
      'a service_role JWT',
      jwt({ iss: 'supabase', ref: 'abcdefghijklmnop', role: 'service_role' }),
      'jwt (service_role key)',
      'secret',
    ],
    [
      'the anon JWT',
      jwt({ iss: 'supabase', ref: 'abcdefghijklmnop', role: 'anon' }),
      'jwt (anon key)',
      'public',
    ],
    [
      'a Supabase secret key',
      `sb_${'secret'}_${repeat('Ab1', 12)}`,
      'supabase secret key (sb_secret_)',
      'secret',
    ],
    [
      'a Supabase publishable key',
      `sb_${'publishable'}_${repeat('Ab1', 12)}`,
      'supabase publishable key (sb_publishable_)',
      'public',
    ],
    ['a live Stripe key', `sk_${'live'}_${repeat('Ab1', 10)}`, 'stripe live key', 'secret'],
    ['a test Stripe key', `sk_${'test'}_${repeat('Ab1', 10)}`, 'stripe test key', 'secret'],
    ['a private key', `-----BEGIN RSA ${'PRIVATE'} KEY-----`, 'private key block', 'secret'],
    ['an AWS access key id', `AKIA${repeat('Q7', 8)}`, 'aws access key id', 'secret'],
    [
      'a database password in a pooler URL',
      `postgresql://postgres.abcdefghijklmnop:${repeat('Zq9', 6)}@aws-0-eu-central-1.pooler.supabase.com:6543/postgres`,
      'password in a connection url',
      'secret',
    ],
    ['an EAS token', `EXPO_${'TOKEN'}=${repeat('Ab1', 14)}`, 'expo / eas token', 'secret'],
    ['a GitHub token', `gh${'p'}_${repeat('Ab1', 12)}`, 'github token', 'secret'],
    [
      'a raw service role key in an assignment',
      `SUPABASE_SERVICE_ROLE_KEY=${repeat('Ab1', 12)}`,
      'service_role key assigned a value',
      'secret',
    ],
  ];

  it.each(SAMPLES)('finds %s, and never prints it', (_label, sample, type, severity) => {
    const { findings, output, status } = scan(`const value = '${sample}';\n`);

    expect(findings).toContainEqual({ line: 1, type, severity });
    // The report is a location and a type. A scanner whose output is itself
    // the leak would be worse than none.
    expect(output).not.toContain(sample);
    expect(status).toBe(severity === 'secret' ? 1 : 0);
  });

  it('leaves placeholders and local defaults alone', () => {
    const { findings, status } = scan(
      [
        'SUPABASE_DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres',
        'DATABASE_URL: ${{ secrets.SUPABASE_STAGING_DB_PASSWORD }}',
        'postgres://user:${DB_PASSWORD}@db.internal/argaman',
        'https://user:hunter2@x.example.com',
        'SUPABASE_SERVICE_ROLE_KEY=',
        '// the service_role key never leaves the Edge Functions runtime',
      ].join('\n'),
    );

    expect(findings).toEqual([]);
    expect(status).toBe(0);
  });

  it(
    'finds no secret in any tracked file',
    () => {
      // The same scan CI runs, over the tree as it is now. Public keys and the
      // reviewed allow-list entries are listed; only a secret fails it.
      const result = spawnSync(process.execPath, [SCANNER, '--tracked'], {
        cwd: ROOT,
        encoding: 'utf8',
      });

      const secrets = result.stdout.split('\n').filter((line) => line.startsWith('SECRET'));
      expect(secrets).toEqual([]);
      expect(result.stdout).toMatch(/findings: 0 secret/);
      expect(result.status).toBe(0);
    },
    TREE_SCAN_TIMEOUT_MS,
  );
});

describe('the workflows', () => {
  const WORKFLOWS = ['ci.yml', 'deploy-staging.yml', 'deploy-production.yml'];

  /** The workflow without its comments, which quote commands on purpose. */
  const code = (file: string): string[] =>
    read(`.github/workflows/${file}`)
      .split('\n')
      .map((line) => line.replace(/\r$/, ''))
      .filter((line) => !line.trimStart().startsWith('#'));

  it.each(WORKFLOWS)('%s reads a secret only as one step variable', (file) => {
    // Any use of the secrets context — not a file that happens to be named
    // scan-secrets.mjs.
    for (const line of code(file).filter((it) => /(^|[^\w-])secrets\.[A-Za-z_]/.test(it))) {
      // No fallback, no string-building, no secret inside a `run:` script:
      // a secret reaches a step as one environment variable, which GitHub
      // masks in the log, and the script reads the variable.
      expect(line).toMatch(/^\s+[A-Z0-9_]+: \$\{\{ secrets\.[A-Z0-9_]+ \}\}$/);
    }
  });

  it.each(WORKFLOWS)('%s never prints a secret', (file) => {
    const lines = code(file);
    const bound = lines
      .map((line) => /^\s+([A-Z0-9_]+): \$\{\{ secrets\./.exec(line)?.[1])
      .filter((name): name is string => name !== undefined);

    // Shell tracing prints every expanded command, values included.
    expect(lines.join('\n')).not.toMatch(/set -[a-z]*x|set -o xtrace|\bprintenv\b/);

    // An echo may name a secret's variable in prose, never expand it — the
    // one exception being the mask instruction itself.
    for (const line of lines.filter((it) => /\becho\b/.test(it) && !it.includes('::add-mask::'))) {
      for (const name of bound) {
        expect(line, `${file}: ${line.trim()}`).not.toMatch(new RegExp(`\\$\\{?${name}\\b`));
      }
    }
  });

  it.each(['deploy-staging.yml', 'deploy-production.yml'])(
    '%s refuses to give the web app anything but a public key',
    (file) => {
      // The anon key reaches every browser. The deploy checks that what it is
      // about to ship is a publishable key or a JWT whose role is anon — never
      // a secret key or the service_role JWT — without printing either.
      const text = code(file).join('\n');
      expect(text).toContain('sb_publishable_');
      expect(text).toContain('claims.role === "anon"');
    },
  );
});
