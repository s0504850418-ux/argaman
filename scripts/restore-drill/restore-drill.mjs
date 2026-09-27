#!/usr/bin/env node
/**
 * The restore drill: Staging's data, restored into an isolated database,
 * verified, and timed.
 *
 * `docs/OPERATIONS.md` section 2.2 sets RPO 24 hours and RTO 4 hours and says
 * plainly that an untested backup is a hope. This is the test. It:
 *
 *   1. opens one read-only, repeatable-read transaction on the source and
 *      exports its snapshot, then counts every table, lists the applied
 *      migrations and adds up the money - all inside that snapshot;
 *   2. runs `pg_dump --snapshot` on the same snapshot, so the dump and the
 *      numbers describe the same instant - that instant is the restore point;
 *   3. creates a brand-new database on a disposable local server, gives it
 *      the Supabase surface the schema needs (the same bootstrap the test
 *      suite uses), and restores the dump into it;
 *   4. counts every table again, compares the migration list and the money,
 *      compares the schema fingerprint of the copy with the source's;
 *   5. runs the down/up check of the newest reversible migrations on the
 *      copy (scripts/db-rollback/rollback-check.mjs);
 *   6. writes a report, and - on Staging - files it in staging_e2e.reports as
 *      kind `restore-drill`, keyed by the commit.
 *
 * What is in the dump, and what is not:
 *   - `public` and `supabase_migrations`, schema and data: every business
 *     table and the CLI's migration history.
 *   - NOT `auth`: password hashes and tokens never leave the project. The
 *     restored copy gets only the ids `public` itself references
 *     (employees.auth_user_id, customer_users.auth_user_id - whatever foreign
 *     keys point at auth.users), read from `public`, not from `auth`, as
 *     empty placeholder identities, so the foreign keys hold. Nobody can sign
 *     in to the copy.
 *   - NOT `storage`: the objects themselves are files in S3, not rows, and a
 *     database dump cannot hold them; Supabase's own backups do not either.
 *   - NOT `vault` (secrets), `cron` and `net` (they would fire jobs and HTTP
 *     calls from the copy), `staging_e2e` (Staging's test accounts and
 *     reports, not business data), `realtime`, `graphql`, `extensions`
 *     (platform-owned; the copy creates the extensions itself).
 *
 * It never writes to the source. The source transaction is READ ONLY;
 * pg_dump only reads; the one write is the report row, through
 * staging_e2e.file_report(), exactly as scripts/file-staging-reports.mjs
 * files the deploy's tables. The target must be on this machine.
 *
 * Environment:
 *   DRILL_TARGET_URL        admin URL of the disposable server (required; local
 *                           hosts only).
 *   DRILL_SOURCE_URL        the source, for a local drill. Without it the source
 *                           is Staging, from SUPABASE_STAGING_PROJECT_REF,
 *                           SUPABASE_STAGING_DB_PASSWORD and
 *                           SUPABASE_STAGING_POOLER_HOST (session port 5432,
 *                           user postgres.<ref>, TLS required).
 *   DRILL_LABEL             what the report calls the source.
 *   DRILL_FILE_REPORT=1     file the report in staging_e2e.reports (Staging only).
 *   DRILL_REPORT_FILE       where the Markdown report goes
 *                           (default test-reports/restore-drill.md).
 *   PG_BIN                  directory holding pg_dump and pg_restore, when they
 *                           are not on PATH. They must be version 17 or newer.
 *   DRILL_RELEASE           the commit the report is filed under (the workflow
 *                           sets it to the checked-out commit); GITHUB_SHA
 *                           otherwise.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import pg from 'pg';

import {
  REPO_ROOT,
  assertLocalDatabase,
  diffFingerprints,
  downUpCheck,
  schemaFingerprint,
  withSessionSettings,
} from '../db-rollback/rollback-check.mjs';

export const DUMPED_SCHEMAS = ['public', 'supabase_migrations'];
const BOOTSTRAP_SQL = path.join(REPO_ROOT, 'tests', 'fixtures', 'supabase-bootstrap.sql');

function print(line) {
  process.stdout.write(`${String(line)}\n`);
}

function required(name, env = process.env) {
  const value = env[name];
  if (value === undefined || value === '') throw new Error(`${name} is not set.`);
  return value;
}

function seconds(ms) {
  return Math.round(ms / 100) / 10;
}

// ---------------------------------------------------------------------------
// Connections
// ---------------------------------------------------------------------------

/**
 * The source as node-pg settings and as libpq environment for pg_dump, so
 * the password never appears on a command line.
 */
export function sourceFromEnvironment(env = process.env) {
  if (env['DRILL_SOURCE_URL']) {
    const url = new URL(env['DRILL_SOURCE_URL']);
    const settings = {
      host: url.hostname,
      port: Number(url.port || 5432),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      database: url.pathname.replace(/^\//, '') || 'postgres',
      ssl: false,
    };
    return { kind: 'url', label: env['DRILL_LABEL'] ?? `local source ${settings.host}`, settings };
  }
  const ref = required('SUPABASE_STAGING_PROJECT_REF', env);
  const settings = {
    host: required('SUPABASE_STAGING_POOLER_HOST', env),
    // Session mode: one real backend per connection, which is what an
    // exported snapshot and pg_dump both need.
    port: 5432,
    user: `postgres.${ref}`,
    password: required('SUPABASE_STAGING_DB_PASSWORD', env),
    database: 'postgres',
    // The pooler presents a certificate signed by Supabase's own authority,
    // which Node's store does not hold (scripts/file-staging-reports.mjs).
    ssl: { rejectUnauthorized: false },
  };
  return { kind: 'staging', label: env['DRILL_LABEL'] ?? 'Staging', settings };
}

function libpqEnvironment(settings) {
  return {
    PGHOST: settings.host,
    PGPORT: String(settings.port),
    PGUSER: settings.user,
    PGPASSWORD: settings.password,
    PGDATABASE: settings.database,
    PGSSLMODE: settings.ssl ? 'require' : 'disable',
    PGAPPNAME: 'argaman-restore-drill',
    PGCONNECT_TIMEOUT: '20',
  };
}

function targetSettings(adminUrl, database) {
  const url = new URL(adminUrl);
  return {
    host: url.hostname,
    port: Number(url.port || 5432),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database,
    ssl: false,
  };
}

function binary(name) {
  const directory = process.env['PG_BIN'];
  const file = process.platform === 'win32' ? `${name}.exe` : name;
  return directory ? path.join(directory, file) : file;
}

function run(command, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else
        reject(
          new Error(
            `${path.basename(command)} exited ${String(code)}: ${stderr.trim().slice(-2000)}`,
          ),
        );
    });
  });
}

// ---------------------------------------------------------------------------
// What is measured inside the snapshot
// ---------------------------------------------------------------------------

async function tablesOf(client) {
  const { rows } = await client.query(
    `select n.nspname as schema, c.relname as name
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = any($1) and c.relkind in ('r', 'p') and not c.relispartition
        and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass
                         and d.objid = c.oid and d.deptype = 'e')
      order by 1, 2`,
    [DUMPED_SCHEMAS],
  );
  return rows;
}

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

async function rowCounts(client) {
  const counts = {};
  for (const table of await tablesOf(client)) {
    const { rows } = await client.query(
      `select count(*)::bigint as n from ${quoteIdent(table.schema)}.${quoteIdent(table.name)}`,
    );
    counts[`${table.schema}.${table.name}`] = Number(rows[0].n);
  }
  return counts;
}

async function appliedMigrations(client) {
  const { rows } = await client.query(
    `select to_regclass('supabase_migrations.schema_migrations') is not null as present`,
  );
  if (!rows[0]?.present) return [];
  const listed = await client.query(
    `select version from supabase_migrations.schema_migrations order by version`,
  );
  return listed.rows.map((row) => row.version);
}

/**
 * A few numbers the business would notice first if a restore lost rows or
 * rewrote values: money in and out, and the counts finance checks after a
 * restore (docs/OPERATIONS.md section 2.4). Each query only runs where its
 * table exists, so the drill keeps working across schema changes.
 */
const INVARIANTS = [
  [
    'charges: count / amount / VAT',
    'public.charges',
    `select count(*)::text || ' / ' || coalesce(sum(amount), 0)::text || ' / ' || coalesce(sum(vat_amount), 0)::text as v from public.charges`,
  ],
  [
    'charges unpaid: count / amount',
    'public.charges',
    `select count(*)::text || ' / ' || coalesce(sum(amount), 0)::text as v from public.charges where status::text = 'unpaid'`,
  ],
  [
    'payments: count / amount',
    'public.payments',
    `select count(*)::text || ' / ' || coalesce(sum(amount), 0)::text as v from public.payments`,
  ],
  [
    'credit notes: count / amount',
    'public.credit_notes',
    `select count(*)::text || ' / ' || coalesce(sum(amount), 0)::text as v from public.credit_notes`,
  ],
  [
    'expenses: count / amount',
    'public.expenses',
    `select count(*)::text || ' / ' || coalesce(sum(amount), 0)::text as v from public.expenses`,
  ],
  [
    'visits completed: count / quota minutes',
    'public.quota_ledger_entries',
    `select count(*)::text || ' / ' || coalesce(sum(minutes), 0)::text as v from public.quota_ledger_entries`,
  ],
  [
    'latest audit_log entry',
    'public.audit_log',
    `select coalesce(max(created_at)::text, 'none') as v from public.audit_log`,
  ],
  [
    'latest migration',
    'supabase_migrations.schema_migrations',
    `select coalesce(max(version), 'none') as v from supabase_migrations.schema_migrations`,
  ],
];

async function invariants(client) {
  return withSessionSettings(client, { TimeZone: 'UTC' }, async () => {
    const values = {};
    for (const [label, table, query] of INVARIANTS) {
      const { rows } = await client.query(`select to_regclass($1) is not null as present`, [table]);
      if (!rows[0]?.present) continue;
      const result = await client.query(query);
      values[label] = String(result.rows[0]?.v);
    }
    return values;
  });
}

/** Every value in public that a foreign key into auth.users holds. */
async function referencedAuthIds(client) {
  const { rows } = await client.query(
    `select c.conrelid::regclass::text as child, a.attname as column_name
       from pg_constraint c
       join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
      where c.contype = 'f' and c.confrelid = to_regclass('auth.users')
        and c.connamespace = 'public'::regnamespace and cardinality(c.conkey) = 1`,
  );
  const ids = new Set();
  const sources = [];
  for (const fk of rows) {
    const found = await client.query(
      `select distinct ${quoteIdent(fk.column_name)}::text as id from ${fk.child} where ${quoteIdent(fk.column_name)} is not null`,
    );
    for (const row of found.rows) ids.add(row.id);
    sources.push(`${fk.child}.${fk.column_name}`);
  }
  return { ids: [...ids].sort(), sources };
}

/** Roles the dumped objects grant to, or that policies name. */
async function referencedRoles(client) {
  const { rows } = await client.query(
    `select distinct pg_get_userbyid(r) as role from (
       select a.grantee as r from pg_class c join pg_namespace n on n.oid = c.relnamespace,
              aclexplode(c.relacl) a where n.nspname = any($1)
       union select a.grantee from pg_proc p join pg_namespace n on n.oid = p.pronamespace,
              aclexplode(p.proacl) a where n.nspname = any($1)
       union select a.grantee from pg_namespace n, aclexplode(n.nspacl) a where n.nspname = any($1)
       union select a.grantee from pg_type t join pg_namespace n on n.oid = t.typnamespace,
              aclexplode(t.typacl) a where n.nspname = any($1)
       union select unnest(p.polroles) from pg_policy p join pg_class c on c.oid = p.polrelid
              join pg_namespace n on n.oid = c.relnamespace where n.nspname = any($1)
     ) s where r <> 0 order by 1`,
    [DUMPED_SCHEMAS],
  );
  return rows.map((row) => row.role);
}

async function sourceExtensions(client) {
  const { rows } = await client.query(
    `select e.extname as name, n.nspname as schema
       from pg_extension e join pg_namespace n on n.oid = e.extnamespace
      where n.nspname in ('extensions', 'public') order by 1`,
  );
  return rows;
}

// ---------------------------------------------------------------------------
// The drill
// ---------------------------------------------------------------------------

export async function runDrill(options = {}) {
  const env = options.env ?? process.env;
  const log = options.log ?? print;
  const source = sourceFromEnvironment(env);
  const targetAdminUrl = required('DRILL_TARGET_URL', env);
  assertLocalDatabase(targetAdminUrl);
  if (source.kind === 'url' && env['DRILL_FILE_REPORT'] === '1') {
    throw new Error(
      'DRILL_FILE_REPORT=1 files into Staging; a local drill writes its report to a file only.',
    );
  }

  const workDirectory = mkdtempSync(path.join(tmpdir(), 'argaman-drill-'));
  const dumpFile = path.join(workDirectory, 'source.dump');
  const report = {
    label: source.label,
    release: env['DRILL_RELEASE'] || env['GITHUB_SHA'] || null,
    startedAt: new Date().toISOString(),
    seconds: {},
    checks: [],
    notes: [],
  };
  const check = (name, ok, detail) => {
    report.checks.push({ name, ok, detail });
    log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
  };

  const totalStarted = Date.now();
  let target = null;
  try {
    // 1 + 2. One snapshot: the numbers, then the dump of the same instant.
    const dumpStarted = Date.now();
    const sourceClient = new pg.Client({
      ...source.settings,
      connectionTimeoutMillis: 20_000,
      application_name: 'argaman-restore-drill',
    });
    await sourceClient.connect();
    let snapshot;
    try {
      await sourceClient.query('begin isolation level repeatable read read only');
      const exported = await sourceClient.query(
        `select pg_export_snapshot() as id, now() as at, current_setting('server_version') as version`,
      );
      snapshot = {
        id: exported.rows[0].id,
        at: new Date(exported.rows[0].at).toISOString(),
        serverVersion: exported.rows[0].version,
        counts: await rowCounts(sourceClient),
        migrations: await appliedMigrations(sourceClient),
        invariants: await invariants(sourceClient),
        authIds: await referencedAuthIds(sourceClient),
        roles: await referencedRoles(sourceClient),
        extensions: await sourceExtensions(sourceClient),
        schema: await schemaFingerprint(sourceClient, DUMPED_SCHEMAS),
      };
      log(`snapshot ${snapshot.id} at ${snapshot.at} (server ${snapshot.serverVersion})`);

      // The exporting transaction stays open until pg_dump has finished: an
      // exported snapshot lives only as long as the transaction that made it.
      await run(
        binary('pg_dump'),
        [
          `--snapshot=${snapshot.id}`,
          '--format=custom',
          '--no-publications',
          '--no-subscriptions',
          ...DUMPED_SCHEMAS.map((schema) => `--schema=${schema}`),
          `--file=${dumpFile}`,
        ],
        libpqEnvironment(source.settings),
      );
    } finally {
      await sourceClient.query('rollback').catch(() => undefined);
      await sourceClient.end().catch(() => undefined);
    }
    report.seconds.dump = seconds(Date.now() - dumpStarted);
    report.restorePoint = snapshot.at;
    report.serverVersion = snapshot.serverVersion;
    report.dumpBytes = statSync(dumpFile).size;
    report.sourceRows = Object.values(snapshot.counts).reduce((total, n) => total + n, 0);
    report.sourceTables = Object.keys(snapshot.counts).length;
    log(
      `dumped ${report.sourceTables} tables, ${report.sourceRows} rows, ${report.dumpBytes} bytes in ${report.seconds.dump}s`,
    );

    // 3. A brand-new database on the disposable server, with the Supabase
    // surface the schema depends on, then the dump.
    const restoreStarted = Date.now();
    const database = `restore_drill_${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}`;
    const admin = new pg.Client({ connectionString: targetAdminUrl });
    await admin.connect();
    try {
      await admin.query(`create database ${quoteIdent(database)}`);
    } finally {
      await admin.end();
    }
    const targetConfig = targetSettings(targetAdminUrl, database);
    target = new pg.Client(targetConfig);
    await target.connect();
    await target.query(readFileSync(BOOTSTRAP_SQL, 'utf8'));

    // The bootstrap gives the copy the platform's default privileges: on a
    // Supabase project every table the migration role creates in `public`
    // hands anon and authenticated TRUNCATE, REFERENCES, TRIGGER and MAINTAIN.
    // A restore creates every table anew, and the dump's grants are written
    // relative to a table's bare default, so those four would land on every
    // restored table on top of them - a copy less locked down than its source
    // (20260927410000 took them away there). They are cleared first; the
    // dump's own default-privilege entries then restore the source's. The
    // same holds for a logical restore into a real Supabase project
    // (docs/OPERATIONS.md section 2.4).
    await target.query(`alter default privileges in schema public
                          revoke all on tables from anon, authenticated;
                        alter default privileges in schema public
                          revoke all on sequences from anon, authenticated`);

    for (const extension of snapshot.extensions) {
      if (
        ['plpgsql', 'pg_net', 'pg_stat_statements', 'pg_graphql', 'supabase_vault'].includes(
          extension.name,
        )
      ) {
        continue;
      }
      try {
        await target.query(
          `create extension if not exists ${quoteIdent(extension.name)} with schema ${quoteIdent(extension.schema)}`,
        );
      } catch (error) {
        report.notes.push(`extension ${extension.name} not created on the copy: ${error.message}`);
      }
    }

    const { rows: targetRoles } = await target.query(`select rolname from pg_roles`);
    const existing = new Set(targetRoles.map((row) => row.rolname));
    for (const role of snapshot.roles.filter((name) => !existing.has(name))) {
      await target.query(`create role ${quoteIdent(role)} nologin`);
      report.notes.push(
        `role ${role} created on the disposable server (nologin) so its grants restore`,
      );
    }

    // The placeholder identities, before the foreign keys arrive.
    if (snapshot.authIds.ids.length > 0) {
      await target.query(
        `insert into auth.users (id) select unnest($1::uuid[]) on conflict (id) do nothing`,
        [snapshot.authIds.ids],
      );
    }

    // Default privileges held for a platform role (supabase_admin on a hosted
    // project) can only be set by that role or a superuser. The copy is
    // restored by the server's ordinary owner, as Supabase's own image would
    // be, so those entries are left out and counted; nothing else is.
    const listing = await run(binary('pg_restore'), ['--list', dumpFile], {});
    const restoringRole = targetConfig.user;
    const skipped = [];
    const kept = listing.stdout
      .split(/\r?\n/)
      .filter((line) => {
        // Every database already has a `public` schema; its grants and its
        // comment are entries of their own and still restore.
        if (/^\d+; \d+ \d+ SCHEMA - public /.test(line)) return false;
        if (!/ DEFAULT ACL /.test(line) || line.startsWith(';')) return true;
        const owner = line.trim().split(/\s+/).pop();
        if (owner === restoringRole) return true;
        skipped.push(line.trim());
        return false;
      })
      .join('\n');
    const listFile = path.join(workDirectory, 'restore.list');
    writeFileSync(listFile, kept);
    if (skipped.length > 0) {
      report.notes.push(
        `${skipped.length} default-privilege entr${skipped.length === 1 ? 'y' : 'ies'} for other roles left out: ${skipped.map((line) => line.split(/\s+/).slice(-4).join(' ')).join('; ')}`,
      );
    }

    await run(
      binary('pg_restore'),
      ['--no-owner', '--exit-on-error', `--use-list=${listFile}`, `--dbname=${database}`, dumpFile],
      libpqEnvironment(targetConfig),
    );
    report.seconds.restore = seconds(Date.now() - restoreStarted);
    log(`restored into ${database} in ${report.seconds.restore}s`);

    // 4. The copy against the snapshot.
    const verifyStarted = Date.now();
    const copyCounts = await rowCounts(target);
    const mismatched = Object.keys({ ...snapshot.counts, ...copyCounts })
      .filter((key) => snapshot.counts[key] !== copyCounts[key])
      .map(
        (key) => `${key}: source ${String(snapshot.counts[key])}, copy ${String(copyCounts[key])}`,
      );
    check(
      `row counts of all ${report.sourceTables} tables equal the snapshot`,
      mismatched.length === 0,
      mismatched.length === 0 ? `${report.sourceRows} rows` : mismatched.slice(0, 10).join('; '),
    );

    const copyMigrations = await appliedMigrations(target);
    const sameMigrations = JSON.stringify(copyMigrations) === JSON.stringify(snapshot.migrations);
    check(
      'supabase_migrations.schema_migrations lists the same versions',
      sameMigrations,
      `${snapshot.migrations.length} versions, latest ${snapshot.migrations.at(-1) ?? 'none'}`,
    );

    const copyInvariants = await invariants(target);
    for (const [label, value] of Object.entries(snapshot.invariants)) {
      check(
        `${label} equal`,
        copyInvariants[label] === value,
        `${value}${copyInvariants[label] === value ? '' : ` vs ${String(copyInvariants[label])}`}`,
      );
    }

    const copySchema = await schemaFingerprint(target, DUMPED_SCHEMAS);
    const structuralAll = diffFingerprints(snapshot.schema, copySchema).filter(
      (difference) => !difference.component.endsWith('_privileges'),
    );
    // A policy written as `x in (a, b, c)` comes back from a dump with its
    // OR chain flattened - the same predicate with its parentheses elsewhere
    // (sameWithoutParentheses in rollback-check.mjs). Reported, not failed;
    // any other difference fails.
    const structural = structuralAll.filter((difference) => !difference.parenthesesOnly);
    for (const difference of structuralAll.filter((entry) => entry.parenthesesOnly)) {
      report.notes.push(
        `${difference.component}: equal except for parentheses (a dump flattens nested OR chains such as \`x in (a, b, c)\`): ${difference.onlyBefore.map((line) => JSON.parse(line).name ?? '?').join(', ')}`,
      );
    }
    check(
      'schema fingerprint (tables, columns, constraints, indexes, policies, functions, triggers, types) equal',
      structural.length === 0,
      structural.length === 0
        ? copySchema.hash.slice(0, 16)
        : structural
            .map(
              (difference) =>
                `${difference.component}: ${JSON.stringify(difference.onlyBefore.slice(0, 2))} / ${JSON.stringify(difference.onlyAfter.slice(0, 2))}`,
            )
            .join(' | ')
            .slice(0, 1500),
    );
    const privileges = diffFingerprints(snapshot.schema, copySchema).filter((difference) =>
      difference.component.endsWith('_privileges'),
    );
    // Failed, not merely reported: a copy that grants a client role more than
    // its source is a restore that reopened what a migration closed (the
    // first local run after 20260927410000 showed exactly that).
    report.privilegesEqual = privileges.length === 0;
    check(
      'privileges (tables, columns, functions, schemas) equal the source',
      privileges.length === 0,
      privileges.length === 0
        ? copySchema.aclHash.slice(0, 16)
        : privileges
            .map(
              (difference) =>
                `${difference.component}: only on the source ${JSON.stringify(difference.onlyBefore.slice(0, 2))} / only on the copy ${JSON.stringify(difference.onlyAfter.slice(0, 2))}`,
            )
            .join(' | ')
            .slice(0, 1500),
    );
    report.authPlaceholders = {
      count: snapshot.authIds.ids.length,
      from: snapshot.authIds.sources,
    };
    report.seconds.verify = seconds(Date.now() - verifyStarted);

    // 5. The down/up check of the newest reversible migrations, on real data.
    const checkStarted = Date.now();
    const rollback = await downUpCheck(target, {
      log: (line) => log(`  ${line}`),
      parenthesesInsensitive: true,
    });
    report.rollback = rollback;
    const rollbackOk =
      rollback.status === 'passed' ||
      rollback.status === 'refused' ||
      rollback.status === 'nothing-to-check';
    check('down/up check on the copy', rollbackOk, describeRollback(rollback));
    report.seconds.rollbackCheck = seconds(Date.now() - checkStarted);
  } catch (error) {
    check('drill ran to the end', false, error instanceof Error ? error.message : String(error));
  } finally {
    if (target !== null) await target.end().catch(() => undefined);
    rmSync(workDirectory, { recursive: true, force: true });
  }
  report.seconds.total = seconds(Date.now() - totalStarted);
  report.ok = report.checks.every((entry) => entry.ok);
  return report;
}

export function describeRollback(result) {
  switch (result.status) {
    case 'passed':
      return `${result.k} migration(s) down and up (${result.versions.join(', ')}): schema identical, ${result.keptData.rows} kept rows identical, survived the down scripts; declared loss ${JSON.stringify(result.declaredLoss)}; lost rows before/after ${result.lostRows.before}/${result.lostRows.after}${result.stoppedAt ? `; stops at ${result.stoppedAt.version} (${result.stoppedAt.reason})` : ''}`;
    case 'refused':
      return `down script of ${result.refused.version} refused on this data - forward-fix only here: ${result.refused.message}; ${result.k} migration(s) went down and up before it; database identical afterwards`;
    case 'nothing-to-check':
      return `no reversible down script at the head: ${result.stoppedAt?.version} (${result.stoppedAt?.reason})`;
    case 'unknown-history':
      return `the copy has migrations this checkout does not know (${result.unknownVersions.join(', ')}); not touched`;
    default:
      return `FAILED: schema ${result.schema?.equal ? 'equal' : `differs ${JSON.stringify(result.schema?.differences).slice(0, 800)}`}; data ${result.keptData?.equal ? 'equal' : `differs ${JSON.stringify(result.keptData?.differences).slice(0, 800)}`}; survived down ${JSON.stringify(result.survivedDown).slice(0, 400)}`;
  }
}

/** The Markdown filed in staging_e2e.reports. Numbers only: no row content, no credential. */
export function renderReport(report) {
  const lines = [];
  lines.push(`${report.ok ? 'restore drill passed' : 'restore drill FAILED'} — ${report.label}`);
  lines.push('');
  lines.push('| measure | value |');
  lines.push('|---|---|');
  lines.push(
    `| source | ${report.label}${report.serverVersion ? ` (PostgreSQL ${report.serverVersion})` : ''} |`,
  );
  lines.push(`| release | ${report.release ?? '—'} |`);
  lines.push(`| restore point (snapshot) | ${report.restorePoint ?? '—'} |`);
  lines.push(`| tables / rows | ${report.sourceTables ?? '—'} / ${report.sourceRows ?? '—'} |`);
  lines.push(`| dump size | ${report.dumpBytes ?? '—'} bytes |`);
  lines.push(`| dump | ${report.seconds.dump ?? '—'} s |`);
  lines.push(`| restore | ${report.seconds.restore ?? '—'} s |`);
  lines.push(`| verify | ${report.seconds.verify ?? '—'} s |`);
  lines.push(`| down/up check | ${report.seconds.rollbackCheck ?? '—'} s |`);
  lines.push(`| total | ${report.seconds.total ?? '—'} s |`);
  const path_ =
    (report.seconds.dump ?? 0) + (report.seconds.restore ?? 0) + (report.seconds.verify ?? 0);
  lines.push(
    `| measured restore path (dump + restore + verify) | ${Math.round(path_ * 10) / 10} s |`,
  );
  lines.push(
    `| RPO of this dump | 0 at the restore point above; the dump is deleted with the runner, so it is not a standing backup |`,
  );
  lines.push(
    `| auth placeholders | ${report.authPlaceholders?.count ?? '—'} ids from ${report.authPlaceholders?.from?.join(', ') ?? '—'} |`,
  );
  lines.push(
    `| privileges equal to source | ${report.privilegesEqual === undefined ? '—' : report.privilegesEqual ? 'yes' : 'no (see notes)'} |`,
  );
  lines.push('');
  lines.push('| check | ok | detail |');
  lines.push('|---|---|---|');
  for (const entry of report.checks) {
    lines.push(
      `| ${entry.name} | ${entry.ok ? '✓' : '✗'} | ${String(entry.detail ?? '')
        .replace(/\|/g, '\\|')
        .replace(/\n/g, ' ')} |`,
    );
  }
  if (report.notes.length > 0) {
    lines.push('');
    for (const note of report.notes) lines.push(`- ${note.replace(/\n/g, ' ')}`);
  }
  lines.push('');
  lines.push(
    'Excluded from the dump: auth (ids only, as empty placeholders), storage objects, vault, cron, net, staging_e2e, realtime, graphql. See scripts/restore-drill/restore-drill.mjs.',
  );
  return `${lines.join('\n')}\n`;
}

async function fileReport(body, release) {
  const ref = required('SUPABASE_STAGING_PROJECT_REF');
  const client = new pg.Client({
    host: required('SUPABASE_STAGING_POOLER_HOST'),
    port: 5432,
    user: `postgres.${ref}`,
    password: required('SUPABASE_STAGING_DB_PASSWORD'),
    database: 'postgres',
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 15_000,
    application_name: 'argaman-restore-drill-report',
  });
  await client.connect();
  try {
    const result = await client.query('select staging_e2e.file_report($1, $2, $3) as id', [
      'restore-drill',
      release,
      body,
    ]);
    return result.rows[0]?.id ?? null;
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function main() {
  const report = await runDrill();
  const body = renderReport(report);
  const reportFile =
    process.env['DRILL_REPORT_FILE'] ?? path.join('test-reports', 'restore-drill.md');
  mkdirSync(path.dirname(reportFile), { recursive: true });
  writeFileSync(reportFile, body);
  writeFileSync(reportFile.replace(/\.md$/, '.json'), `${JSON.stringify(report, null, 2)}\n`);
  print('');
  print(body);
  let filed = true;
  if (process.env['DRILL_FILE_REPORT'] === '1') {
    try {
      const id = await fileReport(body, report.release);
      print(`filed restore-drill as staging_e2e.reports #${String(id)}`);
    } catch (error) {
      filed = false;
      print(`filing the report failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  process.exit(report.ok && filed ? 0 : 1);
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}
