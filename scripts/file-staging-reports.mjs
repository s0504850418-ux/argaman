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
 *
 * It also sweeps the E2E test tickets into demonstration data (round 2b item
 * 10ז), on the same connection, after the reports are filed: one one-way
 * UPDATE marking `is_demo = true` on the tickets whose titles carry the CI
 * test prefixes. See the comment at the sweep itself for why this is CI's own
 * hygiene rather than an API concern. A failed sweep fails the job like a
 * failed filing does, but never stops the reports above from being filed. A
 * run that produced no reports opens no session and sweeps nothing; the next
 * run's sweep back-fills, because it matches every unmarked test ticket, not
 * only this run's.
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

  // --- round 2b item 10ז: CI's test tickets become demonstration data -------
  // The Playwright specs and the role smoke, which ran earlier in this same
  // job, leave tickets titled by fixed test prefixes. Most are tagged at
  // birth — the office slice opens its ticket on a demonstration site and the
  // smoke passes is_demo on create — but the portal spec signs in as a REAL
  // customer on a real site, where the inherit trigger has nothing to
  // inherit, so its ticket arrives un-flagged; earlier runs also left
  // un-flagged tickets behind. This one-way UPDATE marks them all, so the
  // existing "הצג נתוני הדגמה" switch hides them (DECISIONS.md section 42:
  // the flag marks and filters, never deletes; nothing un-marks).
  //
  // It is CI hygiene over rows CI itself created, not a business act — which
  // is why it lives here, in the pipeline's own database session through the
  // pooler, with no API surface and no audit entry, exactly like the report
  // filing above. tests/integration/demo-data.test.ts runs this same
  // statement against a real database.
  //
  // A failure here is loud (it fails the job) but cannot mask the filing,
  // which already happened above.
  try {
    const matched = await client.query(
      `select count(*)::int as n from public.tickets
        where title like 'בדיקה אוטומטית %'
           or title like 'בדיקת קובץ %'
           or title like 'בדיקה ללא תמונה %'`,
    );
    const swept = await client.query(
      `update public.tickets
          set is_demo = true
        where is_demo = false
          and (title like 'בדיקה אוטומטית %'
            or title like 'בדיקת קובץ %'
            or title like 'בדיקה ללא תמונה %')`,
    );
    const line = `demo sweep: marked ${String(swept.rowCount ?? 0)} of ${String(
      matched.rows[0]?.n ?? '?',
    )} test-titled tickets as is_demo; the rest already were.`;
    print(line);
    const filed = await client.query('select staging_e2e.file_report($1, $2, $3) as id', [
      'demo-sweep',
      release,
      line,
    ]);
    print(`filed demo-sweep as staging_e2e.reports #${String(filed.rows[0]?.id ?? '?')}`);
  } catch (error) {
    failures += 1;
    print(`demo sweep failed: ${String(error instanceof Error ? error.message : error)}`);
  }
} catch (error) {
  failures += 1;
  print(`connecting to ${host} failed: ${String(error instanceof Error ? error.message : error)}`);
} finally {
  await client.end().catch(() => undefined);
}

process.exit(failures === 0 ? 0 : 1);
