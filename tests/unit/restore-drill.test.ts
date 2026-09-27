import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  DUMPED_SCHEMAS,
  renderReport,
  runDrill,
  sourceFromEnvironment,
} from '../../scripts/restore-drill/restore-drill.mjs';

/**
 * The restore drill (docs/OPERATIONS.md section 2.5) is run by a workflow
 * nobody can run from here, against Staging. What can be held here: the
 * workflow's triggers and its one write, the connection it makes, and the
 * refusals that keep a copy from ever being written anywhere but this
 * machine or a runner. The drill itself is run end to end on two local
 * servers by scripts/restore-drill/local-drill.mjs.
 */

const WORKFLOW = readFileSync(
  fileURLToPath(new URL('../../.github/workflows/restore-drill.yml', import.meta.url)),
  'utf8',
);
const SCRIPT = readFileSync(
  fileURLToPath(new URL('../../scripts/restore-drill/restore-drill.mjs', import.meta.url)),
  'utf8',
);
const code = WORKFLOW.split('\n')
  .filter((line) => !line.trimStart().startsWith('#'))
  .join('\n');

/** The `run:` blocks of the workflow, as text (as in deploy-workflows.test.ts). */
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

describe('restore-drill.yml', () => {
  it('runs by hand, weekly, and on a push to staging that changes the drill itself', () => {
    expect(code).toMatch(/^on:\n {2}workflow_dispatch:\n/m);
    expect(code).toMatch(/schedule:\n {4}- cron: '\d+ \d+ \* \* \d'/);
    const push = /push:\n {4}branches: \[staging\]\n {4}paths:\n((?: {6}- '.+'\n)+)/.exec(code);
    expect(push).not.toBeNull();
    expect(
      push![1]!
        .trim()
        .split('\n')
        .map((line) => line.trim()),
    ).toEqual([
      "- '.github/workflows/restore-drill.yml'",
      "- 'scripts/restore-drill/**'",
      "- 'scripts/db-rollback/**'",
    ]);
    expect(code).not.toMatch(/pull_request/);
  });

  it('never shares the deploy’s concurrency group, where a queued drill could cancel a queued deploy', () => {
    expect(code).toContain('group: restore-drill');
    expect(code).not.toContain('group: deploy-staging');
  });

  it('reaches Staging with the database password through the pooler, and restores into the runner', () => {
    expect(code).toContain(
      'SUPABASE_STAGING_DB_PASSWORD: ${{ secrets.SUPABASE_STAGING_DB_PASSWORD }}',
    );
    expect(code).toContain(
      "SUPABASE_STAGING_POOLER_HOST: ${{ vars.SUPABASE_STAGING_POOLER_HOST || 'aws-0-eu-central-1.pooler.supabase.com' }}",
    );
    expect(code).toContain(
      'DRILL_TARGET_URL: postgresql://postgres:postgres@127.0.0.1:54322/postgres',
    );
    expect(code).toContain(
      'supabase start --exclude studio,realtime,storage-api,imgproxy,mailpit,edge-runtime',
    );
    // Nothing that migrates, links, deploys or resets a hosted project.
    expect(code).not.toMatch(/supabase (db push|link|db reset|functions deploy|secrets set)/);
    expect(code).not.toContain('SUPABASE_ACCESS_TOKEN');
    expect(code).not.toContain('api.supabase.com');
  });

  it('never interpolates an expression into a shell script', () => {
    for (const block of runBlocks(code)) {
      expect(block.match(/\$\{\{[^}]*\}\}/g) ?? [], block.slice(0, 120)).toEqual([]);
    }
  });
});

describe('restore-drill.mjs', () => {
  it('connects to Staging in the pooler’s session mode, as postgres.<ref>, over TLS', () => {
    const source = sourceFromEnvironment({
      SUPABASE_STAGING_PROJECT_REF: 'rxupwboaoqxcndmhusiy',
      SUPABASE_STAGING_DB_PASSWORD: 'not-a-real-password',
      SUPABASE_STAGING_POOLER_HOST: 'aws-0-eu-central-1.pooler.supabase.com',
    });
    expect(source.kind).toBe('staging');
    expect(source.settings).toMatchObject({
      host: 'aws-0-eu-central-1.pooler.supabase.com',
      port: 5432,
      user: 'postgres.rxupwboaoqxcndmhusiy',
      database: 'postgres',
      ssl: { rejectUnauthorized: false },
    });
  });

  it('dumps the application schemas and nothing that holds secrets, identities or files', () => {
    expect(DUMPED_SCHEMAS).toEqual(['public', 'supabase_migrations']);
    // The one read of an identity: the ids public itself holds, from public.
    expect(SCRIPT).toContain("c.confrelid = to_regclass('auth.users')");
    expect(SCRIPT).not.toMatch(/from auth\.users/);
    expect(SCRIPT).not.toMatch(/encrypted_password|recovery_token|decrypted_secret/);
  });

  it('opens the source read-only and writes to it only through staging_e2e.file_report', () => {
    expect(SCRIPT).toContain("'begin isolation level repeatable read read only'");
    const writes =
      SCRIPT.match(/\b(insert into|update |delete from|truncate |drop |alter )/gi) ?? [];
    // Every write in the file goes to the copy - clearing the platform's
    // default privileges before the restore, then the placeholder identities -
    // and the report goes through the filing function.
    expect(writes.map((write) => write.toLowerCase())).toEqual(['alter ', 'alter ', 'insert into']);
    expect(SCRIPT).toContain('await target.query(`alter default privileges in schema public');
    expect(SCRIPT).toContain('insert into auth.users (id) select unnest($1::uuid[])');
    expect(SCRIPT).toContain('select staging_e2e.file_report($1, $2, $3) as id');
  });

  it('fails a copy whose privileges differ from its source', () => {
    // A restore that hands a client role more than the source did reopens
    // what a migration closed; that is a failed restore, not a note.
    expect(SCRIPT).toContain("'privileges (tables, columns, functions, schemas) equal the source'");
    expect(SCRIPT).not.toContain('reported, not failed): ${privileges');
  });

  it('refuses to restore anywhere but this machine', async () => {
    await expect(
      runDrill({
        env: {
          DRILL_SOURCE_URL: 'postgresql://postgres:postgres@127.0.0.1:5432/drill_source',
          DRILL_TARGET_URL: 'postgresql://postgres:x@db.rxupwboaoqxcndmhusiy.supabase.co/postgres',
        },
        log: () => undefined,
      }),
    ).rejects.toThrow(
      /Refusing to run down scripts against "db\.rxupwboaoqxcndmhusiy\.supabase\.co"/,
    );
  });

  it('never files a local drill into Staging', async () => {
    await expect(
      runDrill({
        env: {
          DRILL_SOURCE_URL: 'postgresql://postgres:postgres@127.0.0.1:5432/drill_source',
          DRILL_TARGET_URL: 'postgresql://postgres:postgres@127.0.0.1:5433/postgres',
          DRILL_FILE_REPORT: '1',
        },
        log: () => undefined,
      }),
    ).rejects.toThrow(/a local drill writes its report to a file only/);
  });

  it('reports numbers and check results only', () => {
    const body = renderReport({
      label: 'local, not Staging',
      release: 'abc1234',
      startedAt: '2026-09-27T00:00:00.000Z',
      restorePoint: '2026-09-27T00:00:01.000Z',
      seconds: { dump: 1, restore: 2, verify: 0.5, rollbackCheck: 1, total: 4.5 },
      checks: [{ name: 'row counts', ok: true, detail: '404 rows' }],
      notes: [],
      ok: true,
    });
    expect(body).toMatch(/^restore drill passed — local, not Staging/);
    expect(body).toContain('| measured restore path (dump + restore + verify) | 3.5 s |');
    expect(body).toContain('| row counts | ✓ | 404 rows |');
  });
});
