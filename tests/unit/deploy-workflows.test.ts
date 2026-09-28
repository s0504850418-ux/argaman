import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

/**
 * QA finding M6: the Production workflow still deployed the web application the
 * way Staging's once did — `next build` followed by an unpinned
 * `npx vercel deploy --prebuilt` with no project ids, which uploads nothing
 * usable and lets the CLI link or create a project by itself.
 *
 * Nothing here runs a workflow. It holds the files to the pattern that was
 * verified on Staging, so the two cannot drift apart again, and to the rules
 * that keep a dispatch input from becoming shell.
 */

function workflow(name: string): string {
  return readFileSync(
    fileURLToPath(new URL(`../../.github/workflows/${name}`, import.meta.url)),
    'utf8',
  );
}

/** The `run:` blocks of a workflow, as text. */
function runBlocks(text: string): string[] {
  const blocks: string[] = [];
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^(\s*)(?:- )?run: ?(.*)$/.exec(lines[index]!);
    if (match === null) continue;
    const indent = match[1]!.length;
    const body = [match[2]!];
    if (match[2] === '|' || match[2] === '>') {
      while (index + 1 < lines.length) {
        const next = lines[index + 1]!;
        if (next.trim() !== '' && next.length - next.trimStart().length <= indent) break;
        body.push(next);
        index += 1;
      }
    }
    blocks.push(body.join('\n'));
  }
  return blocks;
}

describe.each([
  ['deploy-staging.yml', 'VERCEL_PROJECT_ID', 'STAGING'],
  ['deploy-production.yml', 'VERCEL_PRODUCTION_PROJECT_ID', 'PRODUCTION'],
])('%s', (file, projectSecret, prefix) => {
  const text = workflow(file);
  // The workflow without its comments, which quote the old commands on purpose.
  const code = text
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n');

  it('pins the Vercel CLI and every call uses the pinned version', () => {
    expect(text).toMatch(/VERCEL_CLI_VERSION: '\d+\.\d+\.\d+'/);
    const calls = code.match(/npx [^\n]*vercel[^\n]*/g) ?? [];
    expect(calls.length).toBeGreaterThanOrEqual(3);
    for (const call of calls) {
      expect(call).toContain('vercel@${{ env.VERCEL_CLI_VERSION }}');
    }
  });

  it('pulls, builds with the Vercel CLI and deploys exactly that build', () => {
    const pull = text.indexOf(' pull --yes --environment=production');
    const build = text.indexOf(' build --prod');
    const deploy = text.indexOf(' deploy --prebuilt --prod');
    expect(pull).toBeGreaterThan(0);
    expect(build).toBeGreaterThan(pull);
    expect(deploy).toBeGreaterThan(build);
    expect(text).not.toMatch(/--filter @argaman\/admin-web run build/);
  });

  it('pins the Vercel project by id on every Vercel step', () => {
    const vercelSteps = code.split('- name: ').filter((step) => /npx [^\n]*vercel/.test(step));
    expect(vercelSteps.length).toBeGreaterThanOrEqual(2);
    for (const step of vercelSteps) {
      expect(step).toContain(`VERCEL_PROJECT_ID: \${{ secrets.${projectSecret} }}`);
      expect(step).toMatch(/VERCEL_ORG_ID: \$\{\{ secrets\.VERCEL_(PRODUCTION_)?ORG_ID \}\}/);
    }
  });

  it('checks the project ids and Vercel’s variables before the database is touched', () => {
    const pinned = text.indexOf('Check the Vercel project is pinned');
    const agree = text.indexOf("Check Vercel's variables agree with this run");
    const migrate = text.indexOf('supabase db push');
    expect(pinned).toBeGreaterThan(0);
    expect(agree).toBeGreaterThan(pinned);
    expect(migrate).toBeGreaterThan(agree);
    expect(text).toContain('/functions/v1/api"');
    expect(text).toContain(`secrets.${prefix}_API_BASE_URL`);
  });

  it('never interpolates an expression into a shell script', () => {
    for (const block of runBlocks(code)) {
      // The one allowed form is the pinned CLI version, a constant of this file.
      const expressions = (block.match(/\$\{\{[^}]*\}\}/g) ?? []).filter(
        (expression) => expression !== '${{ env.VERCEL_CLI_VERSION }}',
      );
      expect(expressions, block.slice(0, 120)).toEqual([]);
    }
  });
});

describe('deploy-staging.yml alone', () => {
  const text = workflow('deploy-staging.yml');
  const code = text
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n');

  it("files the run's reports through the pooler with the database password, never the Management API", () => {
    /*
     * The Management API runs a scoped token's SQL read-only whatever the
     * request says, and every filing of 2026-09-23 ended in Postgres's log
     * as "cannot execute INSERT in a read-only transaction". The reports go
     * the way the migrations go.
     */
    const filing = code.split('- name: ').find((step) => step.includes('file-staging-reports.mjs'));
    expect(filing).toBeDefined();
    expect(filing).toContain('if: always()');
    expect(filing).toContain(
      'SUPABASE_STAGING_DB_PASSWORD: ${{ secrets.SUPABASE_STAGING_DB_PASSWORD }}',
    );
    expect(filing).toContain('SUPABASE_STAGING_POOLER_HOST:');
    expect(filing).not.toContain('SUPABASE_ACCESS_TOKEN');
    expect(code).not.toContain(
      'api.supabase.com/v1/projects/${PROJECT_REF}/database/query" \\\n            -H "Authorization: Bearer ${SUPABASE_ACCESS_TOKEN}" \\\n            -H \'Content-Type: application/json\' \\\n            --data \'{"query":"select staging_e2e.file_report',
    );
  });

  it('tells the function where the pooler is, so it does not spend direct connections', () => {
    const stamp = code.split('- name: ').find((step) => step.startsWith('Stamp the release'));
    expect(stamp).toBeDefined();
    expect(stamp).toContain('ARGAMAN_DB_POOLER_HOST="${POOLER_HOST}"');
    expect(stamp).toContain('POOLER_HOST: ${{ vars.SUPABASE_STAGING_POOLER_HOST ||');
  });
});

describe('every workflow file is well-formed', () => {
  const files = ['ci.yml', 'deploy-staging.yml', 'deploy-production.yml', 'restore-drill.yml'];

  it.each(files)('%s parses as YAML, with the shape a workflow needs', (file) => {
    const parsed = parseYaml(workflow(file)) as { on?: unknown; jobs?: Record<string, unknown> };
    expect(parsed).toBeTypeOf('object');
    expect(parsed.on).toBeDefined();
    expect(parsed.jobs).toBeTypeOf('object');
    expect(Object.keys(parsed.jobs ?? {}).length).toBeGreaterThan(0);
  });

  function scriptsUnder(dir: string): string[] {
    const root = fileURLToPath(new URL(`../../${dir}/`, import.meta.url));
    const found: string[] = [];
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        found.push(...scriptsUnder(`${dir}/${entry.name}`));
      } else if (entry.name.endsWith('.mjs') || entry.name.endsWith('.js')) {
        found.push(`${dir}/${entry.name}`);
      }
    }
    return found;
  }

  it.each(scriptsUnder('scripts'))(
    'node --check accepts %s (the workflows shell out to it, never typechecked otherwise)',
    (path) => {
      // These scripts run under CI's plain `node`, outside pnpm's workspace
      // TypeScript project — `pnpm run verify` never parses them, so a syntax
      // error here is only ever caught by actually running the workflow.
      expect(() =>
        execFileSync('node', ['--check', fileURLToPath(new URL(`../../${path}`, import.meta.url))]),
      ).not.toThrow();
    },
  );
});

describe('deploy-production.yml alone', () => {
  const text = workflow('deploy-production.yml');

  it('runs only by hand, after the phrase, on an existing version tag, behind the environment', () => {
    expect(text).toMatch(/^on:\n {2}workflow_dispatch:/m);
    expect(text).not.toMatch(/^\s+(push|pull_request|schedule):/m);
    expect(text).toContain('if [ "${CONFIRM}" != "DEPLOY-PRODUCTION" ]; then');
    expect(text).toContain("grep -Eq '^v[0-9]+\\.[0-9]+\\.[0-9]+$'");
    expect(text).toContain('ref: refs/tags/${{ inputs.release }}');
    expect(text).toContain('environment: production');
  });

  it('refuses the Staging Vercel project and the Staging Supabase project', () => {
    expect(text).toContain('VERCEL_PRODUCTION_PROJECT_ID is the Staging project');
    expect(text).toContain('PRODUCTION_SUPABASE_URL is the Staging project');
    expect(text).toContain('SUPABASE_PRODUCTION_PROJECT_REF is the Staging project');
  });

  it("checks readiness the way Staging does: the project's secret key on apikey, never a JWT bearer", () => {
    // The Staging fix of 0599954 was never ported; a Production deploy would
    // have failed its readiness gate with 403 (found 2026-09-24).
    expect(text).not.toContain('SERVICE_ROLE_KEY');
    expect(text).toContain('api-keys?reveal=true');
    expect(text).toContain('echo "::add-mask::${secret_key}"');
    expect(text).toContain('-H "apikey: ${secret_key}"');
  });

  it('stamps the pooler host, and refuses to go on without it', () => {
    expect(text).toContain('POOLER_HOST: ${{ vars.SUPABASE_PRODUCTION_POOLER_HOST }}');
    expect(text).toContain('ARGAMAN_DB_POOLER_HOST="${POOLER_HOST}"');
    expect(text).toContain('SUPABASE_PRODUCTION_POOLER_HOST is not set');
  });

  it("uses Production's own access token, never Staging's by fallback", () => {
    expect(text).not.toContain('secrets.SUPABASE_ACCESS_TOKEN }}');
    expect(text).toContain('secrets.SUPABASE_PRODUCTION_ACCESS_TOKEN');
  });

  it('reads no E2E secret', () => {
    expect(text).not.toMatch(/secrets.E2E_/);
  });

  it('pins the Supabase CLI', () => {
    expect(text).toMatch(/SUPABASE_CLI_VERSION: '\d+\.\d+\.\d+'/);
    expect(text).toContain('version: ${{ env.SUPABASE_CLI_VERSION }}');
  });
});
