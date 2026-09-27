#!/usr/bin/env node
/**
 * The restore drill, run on this machine against a local stand-in for
 * Staging - so the drill's own code is proven before a workflow runs it.
 *
 * Two throwaway PostgreSQL 17 servers (the embedded server the test suite
 * uses): a source built the way Staging was built - the Supabase surface,
 * every migration in order with the CLI's history table filled in as
 * `supabase db push` fills it, the seed, and then the demonstration month
 * (which only loads once the seed's staff and price list exist, exactly as on
 * Staging) - and an empty target. Then scripts/restore-drill/restore-drill.mjs
 * does everything it does in CI: snapshot, dump, restore into a new database
 * on the target, verify, down/up check, report.
 *
 * Its numbers are local numbers, not Staging's: the report says so.
 *
 * Needs pg_dump and pg_restore 17 (PG_BIN, or on PATH). Writes
 * test-reports/restore-drill.local.md unless DRILL_REPORT_FILE says otherwise.
 */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import pg from 'pg';

import { REPO_ROOT, listMigrations } from '../db-rollback/rollback-check.mjs';
import { renderReport, runDrill } from './restore-drill.mjs';

function print(line) {
  process.stdout.write(`${String(line)}\n`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

/**
 * embedded-postgres hooks process exit with a fixed code of 0 (see
 * keepExitCodeThroughEmbeddedShutdown in tests/helpers/database.ts); this
 * script stops its servers itself and exits with its own code.
 */
function keepExitCode() {
  const fromEmbedded = createRequire(createRequire(import.meta.url).resolve('embedded-postgres'));
  const hook = fromEmbedded('async-exit-hook');
  for (const event of ['beforeExit', 'exit']) {
    if (hook.hookedEvents().includes(event)) hook.unhookEvent(event);
  }
}

async function startServer(label) {
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const databaseDir = mkdtempSync(path.join(tmpdir(), `argaman-drill-${label}-`));
  const port = await freePort();
  const server = new EmbeddedPostgres({
    databaseDir,
    user: 'postgres',
    password: 'postgres',
    port,
    persistent: true,
    // The server's own log would bury the drill's; a failed statement still
    // reaches the drill as an error on its connection.
    onLog: () => undefined,
    onError: () => undefined,
  });
  await server.initialise();
  await server.start();
  return {
    url: `postgresql://postgres:postgres@127.0.0.1:${port}/postgres`,
    stop: async () => {
      await server.stop();
      try {
        rmSync(databaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      } catch {
        print(`left ${databaseDir} behind`);
      }
    },
  };
}

async function buildSource(adminUrl) {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query('create database drill_source');
  await admin.end();
  const url = adminUrl.replace(/\/postgres$/, '/drill_source');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(
      readFileSync(path.join(REPO_ROOT, 'tests', 'fixtures', 'supabase-bootstrap.sql'), 'utf8'),
    );
    // The CLI's own history table, as `supabase db push` keeps it on Staging.
    await client.query(`create schema supabase_migrations;
      create table supabase_migrations.schema_migrations
        (version text not null primary key, statements text[], name text)`);
    const migrations = listMigrations();
    for (const migration of migrations) {
      const sql = readFileSync(migration.file, 'utf8');
      await client.query('begin');
      await client.query(sql);
      await client.query(
        `insert into supabase_migrations.schema_migrations (version, statements, name)
         values ($1, $2, $3)`,
        [migration.version, [sql], migration.name],
      );
      await client.query('commit');
    }
    await client.query(readFileSync(path.join(REPO_ROOT, 'supabase', 'seed.sql'), 'utf8'));
    // The demonstration month loads only once the seed's staff and the
    // owner's price list exist - as it did on Staging.
    const demo = migrations.find((migration) => migration.name === 'demo_month_on_staging');
    if (demo !== undefined) await client.query(readFileSync(demo.file, 'utf8'));
    const { rows } = await client.query(
      `select (select count(*) from public.customers where is_demo) as demo_customers,
              (select count(*) from public.customers) as customers`,
    );
    print(
      `local source: ${migrations.length} migrations, ${rows[0].customers} customers (${rows[0].demo_customers} demonstration)`,
    );
  } finally {
    await client.end();
  }
  return url;
}

async function main() {
  keepExitCode();
  const servers = [];
  let code = 1;
  try {
    const sourceServer = await startServer('source');
    servers.push(sourceServer);
    const targetServer = await startServer('target');
    servers.push(targetServer);
    const sourceUrl = await buildSource(sourceServer.url);

    const env = {
      ...process.env,
      DRILL_SOURCE_URL: sourceUrl,
      DRILL_TARGET_URL: targetServer.url,
      DRILL_LABEL:
        'local, not Staging (embedded PostgreSQL 17: migrations + seed + demonstration month)',
    };
    delete env['DRILL_FILE_REPORT'];
    const report = await runDrill({ env });
    const body = renderReport(report);
    const reportFile =
      process.env['DRILL_REPORT_FILE'] ?? path.join('test-reports', 'restore-drill.local.md');
    mkdirSync(path.dirname(reportFile), { recursive: true });
    writeFileSync(reportFile, body);
    writeFileSync(reportFile.replace(/\.md$/, '.json'), `${JSON.stringify(report, null, 2)}\n`);
    print('');
    print(body);
    code = report.ok ? 0 : 1;
  } finally {
    for (const server of servers.reverse()) await server.stop().catch(() => undefined);
  }
  process.exit(code);
}

await main();
