#!/usr/bin/env node
/**
 * Files the tables a Staging run produced in `staging_e2e.reports`.
 *
 * The timing spec and the role smoke each write their table to a file under
 * a directory (`test-reports/` in the deploy workflow); this reads every
 * `*.md` there and files each as one row, the file's name as the kind and
 * the deployed commit as the release. A person then reads a deploy's numbers
 * from the database, without opening a workflow log.
 *
 * Why the database password and the pooler, and not the Management API: the
 * token the pipeline holds is a *scoped* personal access token, and the
 * Management API runs a scoped token's SQL in a read-only transaction
 * whatever the request says — every filing attempt from 2026-09-23 ended in
 * Postgres's log as "cannot execute INSERT in a read-only transaction",
 * while the same statement through a full-scope token filed at once. The
 * pipeline already holds the database password for `supabase db push`, so
 * the reports go the way the migrations do: a direct session through
 * Supavisor, as the `postgres` role, calling the same security-definer
 * function.
 *
 * TLS: the pooler presents a certificate signed by Supabase's own authority,
 * which Node's store does not hold, so the connection is encrypted without
 * verifying the chain. The password never travels in the clear regardless —
 * SCRAM-SHA-256 exchanges a proof, not the secret — and what travels after it
 * is a test table.
 *
 * Environment: SUPABASE_STAGING_PROJECT_REF, SUPABASE_STAGING_DB_PASSWORD,
 * SUPABASE_STAGING_POOLER_HOST; GITHUB_SHA names the release. Missing
 * configuration and a failed filing both exit non-zero: a report that is not
 * filed is a run nobody can audit, and that must be loud.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';

import pg from 'pg';

function print(line) {
  process.stdout.write(`${String(line)}\n`);
}

function required(name) {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} is not set.`);
  return value;
}

const directory = process.argv[2] ?? 'test-reports';

let files = [];
try {
  files = readdirSync(directory)
    .filter((name) => name.endsWith('.md'))
    .sort();
} catch {
  files = [];
}

if (files.length === 0) {
  print(`no reports under ${directory}; nothing to file.`);
  process.exit(0);
}

const ref = required('SUPABASE_STAGING_PROJECT_REF');
const password = required('SUPABASE_STAGING_DB_PASSWORD');
const host = required('SUPABASE_STAGING_POOLER_HOST');
const release = process.env['GITHUB_SHA'] ?? null;

const client = new pg.Client({
  host,
  // Session mode: one statement per report, then the connection closes.
  port: 5432,
  user: `postgres.${ref}`,
  password,
  database: 'postgres',
  ssl: { rejectUnauthorized: false },
  connectionTimeoutMillis: 15_000,
  application_name: 'argaman-deploy-reports',
});

let failures = 0;
try {
  await client.connect();
  for (const name of files) {
    const kind = basename(name, '.md');
    const body = readFileSync(join(directory, name), 'utf8');
    try {
      const result = await client.query('select staging_e2e.file_report($1, $2, $3) as id', [
        kind,
        release,
        body,
      ]);
      print(`filed ${kind} as staging_e2e.reports #${String(result.rows[0]?.id ?? '?')}`);
    } catch (error) {
      failures += 1;
      print(`filing ${kind} failed: ${String(error instanceof Error ? error.message : error)}`);
    }
  }
} catch (error) {
  failures += 1;
  print(`connecting to ${host} failed: ${String(error instanceof Error ? error.message : error)}`);
} finally {
  await client.end().catch(() => undefined);
}

process.exit(failures === 0 ? 0 : 1);
