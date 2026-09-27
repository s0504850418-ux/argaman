#!/usr/bin/env node
/**
 * Down scripts, and the check that they really undo what they claim.
 *
 * `docs/RELEASE.md` section 3.7 and `docs/OPERATIONS.md` section 6 made the
 * database forward-fix only, because a down-migration may destroy rows that
 * arrived after the change. That stays the default. What this adds is a
 * rollback path for the migrations where one is safe, and a way to prove it
 * on a copy of the database rather than to hope:
 *
 *   - every migration from `ROLLBACK_CUTOFF_VERSION` on has a down script at
 *     `supabase/rollbacks/<version>_<name>.down.sql` - outside
 *     `supabase/migrations`, so the Supabase CLI can never apply one;
 *   - each down script opens with a header saying what it undoes and what it
 *     costs: `policy: reversible` or `policy: forward-fix-only` (with a
 *     `reason:`), `loses-column: schema.table.column` for a value that does
 *     not come back, `loses-table: schema.table` for a table it drops with
 *     its rows, `loses-rows-where: <boolean column>` for rows it
 *     removes, and `refuses-when:` for the condition under which it raises
 *     and changes nothing;
 *   - `downUpCheck` takes a database, finds the newest run of applied
 *     migrations whose down scripts are reversible, fingerprints the schema
 *     and the data, runs those down scripts newest first, fingerprints the
 *     data that should have survived, applies the migrations again oldest
 *     first, and fingerprints everything once more. The schema must come back
 *     identical, and every row and value the headers do not declare lost must
 *     be identical both after the down scripts and after the migrations are
 *     applied again.
 *
 * The integration suite runs the check on a fresh database
 * (tests/integration/migration-rollbacks.test.ts); the restore drill runs it
 * on a restored copy of Staging (scripts/restore-drill/restore-drill.mjs).
 * It is never run against a hosted project: as a command it refuses any host
 * but this machine.
 *
 * Command line: `node scripts/db-rollback/rollback-check.mjs <postgres url>`
 * prints the check's result as JSON and exits non-zero unless it passed.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '..', '..');
export const MIGRATIONS_DIR = path.join(REPO_ROOT, 'supabase', 'migrations');
export const ROLLBACKS_DIR = path.join(REPO_ROOT, 'supabase', 'rollbacks');

/**
 * Every migration at or after this version must have a down script.
 *
 * The first migration of the 2026-09-27 release-gates round. Earlier
 * migrations are forward-fix only by policy (docs/RELEASE.md section 3.7);
 * nobody writes down scripts for them retroactively. A migration merged after
 * this one - from any branch - needs its down script, or a forward-fix-only
 * one with its reason, in the same commit.
 */
export const ROLLBACK_CUTOFF_VERSION = '20260927300000';

/**
 * Migrations past the cutoff that are known to be arriving without a down
 * script yet: the other branches of the release-gates round, written in
 * parallel with this rule. tests/unit/migration-rollbacks.test.ts tolerates a
 * missing down script for exactly these versions and no others, and fails
 * once a listed version has one (the line is then stale and goes).
 *
 * At integration each gets `supabase/rollbacks/<version>_<name>.down.sql` -
 * reversible, or forward-fix-only with its reason - and its line here is
 * deleted. The list must be empty before a release (docs/RELEASE.md section
 * 4). While one of them is the newest migration, the down/up check cannot
 * reach below it; the integration test then checks the migrations before it
 * (checkablePrefix).
 */
export const AWAITING_DOWN_SCRIPT = {
  20260927460000: 'release-gates agent D2 (health, retries, secrets, load)',
};

/**
 * The migrations up to, not including, the first one still awaiting its
 * down script: the longest prefix of the checkout whose head the down/up
 * check can reach.
 */
export function checkablePrefix(migrations, awaiting = AWAITING_DOWN_SCRIPT) {
  const index = migrations.findIndex(
    (migration) => migration.version !== null && migration.version in awaiting,
  );
  return index === -1 ? migrations : migrations.slice(0, index);
}

const MIGRATION_FILE = /^(\d{14})_([a-z0-9]+(?:_[a-z0-9]+)*)\.sql$/;
const ROLLBACK_FILE = /^(\d{14})_([a-z0-9]+(?:_[a-z0-9]+)*)\.down\.sql$/;

/** The migrations of this checkout, oldest first. */
export function listMigrations(directory = MIGRATIONS_DIR) {
  return readdirSync(directory)
    .filter((name) => name.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b, 'en'))
    .map((name) => {
      const match = MIGRATION_FILE.exec(name);
      return {
        file: path.join(directory, name),
        filename: name,
        version: match?.[1] ?? null,
        name: match?.[2] ?? null,
      };
    });
}

/**
 * Reads the `-- key: value` lines at the top of a down script, up to the
 * first line that is not a comment of that shape.
 */
export function parseRollbackHeader(sql) {
  const header = {
    rollbackOf: null,
    policy: null,
    reason: null,
    losesColumns: [],
    losesRowsWhere: [],
    losesTables: [],
    refusesWhen: [],
  };
  for (const raw of sql.split(/\r?\n/)) {
    const line = raw.trim();
    const match = /^--\s*([a-z-]+):\s*(.+?)\s*$/.exec(line);
    if (match === null) break;
    const [, key, value] = match;
    switch (key) {
      case 'rollback-of':
        header.rollbackOf = value;
        break;
      case 'policy':
        header.policy = value;
        break;
      case 'reason':
        header.reason = value;
        break;
      case 'loses-column':
        header.losesColumns.push(value);
        break;
      case 'loses-table':
        header.losesTables.push(value);
        break;
      case 'loses-rows-where':
        header.losesRowsWhere.push(value);
        break;
      case 'refuses-when':
        header.refusesWhen.push(value);
        break;
      default:
        throw new Error(`Unknown rollback header "${key}" in a down script.`);
    }
  }
  return header;
}

/** The down scripts of this checkout, keyed by version. */
export function listRollbacks(directory = ROLLBACKS_DIR) {
  let names = [];
  try {
    names = readdirSync(directory).filter((name) => name.endsWith('.sql'));
  } catch {
    names = [];
  }
  return names
    .sort((a, b) => a.localeCompare(b, 'en'))
    .map((name) => {
      const match = ROLLBACK_FILE.exec(name);
      const file = path.join(directory, name);
      const sql = readFileSync(file, 'utf8');
      return {
        file,
        filename: name,
        version: match?.[1] ?? null,
        name: match?.[2] ?? null,
        sql,
        header: parseRollbackHeader(sql),
      };
    });
}

/**
 * The newest run of applied migrations that can be rolled back, newest first,
 * and where and why the run stops.
 *
 * `appliedVersions` is the database's own list (supabase_migrations), or null
 * for a database that has no such list - the test harness applies every file
 * of the checkout - in which case every migration counts as applied.
 */
export function rollbackPlan({ migrations, rollbacks, appliedVersions = null }) {
  const byVersion = new Map(rollbacks.map((rollback) => [rollback.version, rollback]));
  const applied =
    appliedVersions === null
      ? migrations
      : migrations.filter((migration) => appliedVersions.includes(migration.version));
  const run = [];
  let stoppedAt = null;
  for (const migration of [...applied].reverse()) {
    const rollback = byVersion.get(migration.version);
    if (rollback === undefined) {
      stoppedAt = {
        version: migration.version,
        reason:
          migration.version !== null && migration.version < ROLLBACK_CUTOFF_VERSION
            ? 'before the rollback cutoff: forward-fix only by policy'
            : migration.version !== null && migration.version in AWAITING_DOWN_SCRIPT
              ? 'awaiting its down script (AWAITING_DOWN_SCRIPT)'
              : 'no down script',
      };
      break;
    }
    if (rollback.header.policy !== 'reversible') {
      stoppedAt = {
        version: migration.version,
        reason: `forward-fix only: ${rollback.header.reason ?? 'no reason given'}`,
      };
      break;
    }
    run.push({ migration, rollback });
  }
  return { run, stoppedAt };
}

// ---------------------------------------------------------------------------
// Fingerprints
// ---------------------------------------------------------------------------

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

/** Objects an extension owns are the extension's, not the application's. */
const NOT_EXTENSION_MEMBER = (classCatalog, objectColumn) => `
  not exists (select 1 from pg_depend dep
               where dep.classid = '${classCatalog}'::regclass
                 and dep.objid = ${objectColumn}
                 and dep.deptype = 'e')`;

/** The component queries of a schema fingerprint. $1 is the schema list. */
const SCHEMA_QUERIES = {
  schemas: `
    select n.nspname as schema, obj_description(n.oid, 'pg_namespace') as comment
      from pg_namespace n where n.nspname = any($1)`,
  relations: `
    select n.nspname as schema, c.relname as name, c.relkind as kind,
           c.relpersistence as persistence, c.relrowsecurity as rls,
           c.relforcerowsecurity as force_rls,
           coalesce(array_to_string(c.reloptions, ','), '') as options,
           case when c.relkind in ('v', 'm') then pg_get_viewdef(c.oid, true) end as definition,
           obj_description(c.oid, 'pg_class') as comment
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = any($1) and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')
       and ${NOT_EXTENSION_MEMBER('pg_class', 'c.oid')}`,
  columns: `
    select n.nspname as schema, c.relname as relation,
           row_number() over (partition by c.oid order by a.attnum) as position,
           a.attname as name, format_type(a.atttypid, a.atttypmod) as type,
           a.attnotnull as not_null, pg_get_expr(d.adbin, d.adrelid) as default_value,
           a.attidentity as identity, a.attgenerated as generated,
           case when a.attcollation <> 0 then (select collname from pg_collation where oid = a.attcollation) end as collation,
           col_description(c.oid, a.attnum) as comment
      from pg_attribute a
      join pg_class c on c.oid = a.attrelid
      join pg_namespace n on n.oid = c.relnamespace
      left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
     where n.nspname = any($1) and c.relkind in ('r', 'p', 'v', 'm', 'f')
       and a.attnum > 0 and not a.attisdropped
       and ${NOT_EXTENSION_MEMBER('pg_class', 'c.oid')}`,
  constraints: `
    select n.nspname as schema, c.relname as relation, co.conname as name, co.contype as type,
           pg_get_constraintdef(co.oid, true) as definition,
           co.condeferrable as deferrable, co.condeferred as deferred
      from pg_constraint co
      join pg_class c on c.oid = co.conrelid
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = any($1) and ${NOT_EXTENSION_MEMBER('pg_class', 'c.oid')}`,
  indexes: `
    select i.schemaname as schema, i.tablename as relation, i.indexname as name,
           i.indexdef as definition
      from pg_indexes i where i.schemaname = any($1)`,
  policies: `
    select p.schemaname as schema, p.tablename as relation, p.policyname as name,
           p.permissive, array_to_string(p.roles, ',') as roles, p.cmd, p.qual, p.with_check
      from pg_policies p where p.schemaname = any($1)`,
  functions: `
    select n.nspname as schema, p.proname as name,
           pg_get_function_identity_arguments(p.oid) as arguments, p.prokind as kind,
           case when p.prokind <> 'a' then pg_get_functiondef(p.oid) end as definition,
           obj_description(p.oid, 'pg_proc') as comment
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = any($1) and ${NOT_EXTENSION_MEMBER('pg_proc', 'p.oid')}`,
  triggers: `
    select n.nspname as schema, c.relname as relation, t.tgname as name,
           t.tgenabled as enabled, pg_get_triggerdef(t.oid, true) as definition
      from pg_trigger t
      join pg_class c on c.oid = t.tgrelid
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = any($1) and not t.tgisinternal`,
  types: `
    select n.nspname as schema, t.typname as name, t.typtype as kind,
           case t.typtype
             when 'e' then (select string_agg(e.enumlabel, ',' order by e.enumsortorder)
                              from pg_enum e where e.enumtypid = t.oid)
             when 'd' then format_type(t.typbasetype, t.typtypmod)
                           || ' notnull=' || t.typnotnull::text
                           || coalesce(' default ' || t.typdefault, '')
                           || coalesce(' ' || (select string_agg(pg_get_constraintdef(k.oid, true), ' ' order by k.conname)
                                                 from pg_constraint k where k.contypid = t.oid), '')
             when 'c' then (select string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod), ',' order by a.attnum)
                              from pg_attribute a where a.attrelid = t.typrelid and a.attnum > 0 and not a.attisdropped)
           end as definition,
           obj_description(t.oid, 'pg_type') as comment
      from pg_type t join pg_namespace n on n.oid = t.typnamespace
     where n.nspname = any($1) and t.typtype in ('e', 'd', 'c')
       and (t.typtype <> 'c' or (select c.relkind from pg_class c where c.oid = t.typrelid) = 'c')
       and ${NOT_EXTENSION_MEMBER('pg_type', 't.oid')}`,
  sequences: `
    select s.schemaname as schema, s.sequencename as name, s.data_type::text as type,
           s.start_value::text as start_value, s.min_value::text as min_value,
           s.max_value::text as max_value, s.increment_by::text as increment_by, s.cycle
      from pg_sequences s where s.schemaname = any($1)`,
};

/**
 * Privileges, kept apart from the structure: a copy restored with
 * `--no-owner` can differ from its source here for reasons that are not a
 * broken restore, so the restore drill reports this component rather than
 * failing on it. The down/up check compares it with the rest.
 */
const ACL_QUERIES = {
  relation_privileges: `
    select n.nspname as schema, c.relname as name,
           case when a.grantee = 0 then 'PUBLIC'
                when a.grantee = c.relowner then '<owner>'
                else pg_get_userbyid(a.grantee) end as grantee,
           a.privilege_type as privilege, a.is_grantable as grantable
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace,
           aclexplode(coalesce(c.relacl, acldefault((case when c.relkind = 'S' then 's' else 'r' end)::"char", c.relowner))) a
     where n.nspname = any($1) and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')
       and ${NOT_EXTENSION_MEMBER('pg_class', 'c.oid')}`,
  column_privileges: `
    select n.nspname as schema, c.relname as relation, at.attname as name,
           case when a.grantee = 0 then 'PUBLIC'
                when a.grantee = c.relowner then '<owner>'
                else pg_get_userbyid(a.grantee) end as grantee,
           a.privilege_type as privilege
      from pg_attribute at
      join pg_class c on c.oid = at.attrelid
      join pg_namespace n on n.oid = c.relnamespace,
           aclexplode(at.attacl) a
     where n.nspname = any($1) and at.attacl is not null and not at.attisdropped`,
  function_privileges: `
    select n.nspname as schema, p.proname as name,
           pg_get_function_identity_arguments(p.oid) as arguments,
           case when a.grantee = 0 then 'PUBLIC'
                when a.grantee = p.proowner then '<owner>'
                else pg_get_userbyid(a.grantee) end as grantee,
           a.privilege_type as privilege
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace,
           aclexplode(coalesce(p.proacl, acldefault('f'::"char", p.proowner))) a
     where n.nspname = any($1) and ${NOT_EXTENSION_MEMBER('pg_proc', 'p.oid')}`,
  schema_privileges: `
    select n.nspname as schema,
           case when a.grantee = 0 then 'PUBLIC'
                when a.grantee = n.nspowner then '<owner>'
                else pg_get_userbyid(a.grantee) end as grantee,
           a.privilege_type as privilege
      from pg_namespace n, aclexplode(coalesce(n.nspacl, acldefault('n'::"char", n.nspowner))) a
     where n.nspname = any($1)`,
};

function canonicalRows(rows) {
  return rows.map((row) => JSON.stringify(row)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

async function componentFingerprints(client, queries, schemas) {
  const components = {};
  for (const [name, query] of Object.entries(queries)) {
    const { rows } = await client.query(query, [schemas]);
    const lines = canonicalRows(rows);
    components[name] = { hash: sha256(lines.join('\n')), count: lines.length, lines };
  }
  return components;
}

/** The schemas an application owns in this database: public, and the CLI's history if present. */
export async function applicationSchemas(client) {
  const { rows } = await client.query(
    `select array_agg(nspname order by nspname) as schemas
       from pg_namespace where nspname in ('public', 'supabase_migrations')`,
  );
  return rows[0]?.schemas ?? ['public'];
}

/**
 * Structure and privileges of the given schemas, as per-component hashes.
 * `hash` covers the structure only; `aclHash` the privileges.
 */
export async function schemaFingerprint(client, schemas) {
  const structure = await componentFingerprints(client, SCHEMA_QUERIES, schemas);
  const privileges = await componentFingerprints(client, ACL_QUERIES, schemas);
  return {
    hash: sha256(
      Object.values(structure)
        .map((component) => component.hash)
        .join(':'),
    ),
    aclHash: sha256(
      Object.values(privileges)
        .map((component) => component.hash)
        .join(':'),
    ),
    components: { ...structure, ...privileges },
  };
}

/** Which components differ, and a few lines from each side of the difference. */
export function diffFingerprints(before, after, sample = 5) {
  const differences = [];
  const names = new Set([...Object.keys(before.components), ...Object.keys(after.components)]);
  for (const name of names) {
    const left = before.components[name];
    const right = after.components[name];
    if (left?.hash === right?.hash) continue;
    const leftLines = new Set(left?.lines ?? []);
    const rightLines = new Set(right?.lines ?? []);
    const onlyBefore = [...leftLines].filter((line) => !rightLines.has(line));
    const onlyAfter = [...rightLines].filter((line) => !leftLines.has(line));
    differences.push({
      component: name,
      parenthesesOnly: sameWithoutParentheses(onlyBefore, onlyAfter),
      onlyBefore: onlyBefore.slice(0, sample),
      onlyAfter: onlyAfter.slice(0, sample),
    });
  }
  return differences;
}

/**
 * True when two sets of catalog lines differ only in where the parentheses
 * fall. PostgreSQL stores `x in (a, b, c)` as nested ORs and deparses it as
 * `((x = a) OR (x = b)) OR (x = c)`; a dump carries that text, and parsing it
 * again flattens the chain to `(x = a) OR (x = b) OR (x = c)`. The two are
 * the same predicate. A copy restored from a dump shows this on every such
 * policy (sos_requests_select is one), so the restore drill - and a down/up
 * check on that copy - reports such a difference instead of failing on it.
 */
function sameWithoutParentheses(left, right) {
  if (left.length === 0 || left.length !== right.length) return false;
  const strip = (line) => line.replace(/[()\s]/g, '');
  const a = left.map(strip).sort();
  const b = right.map(strip).sort();
  return a.every((line, index) => line === b[index]);
}

const VOLATILE_DEFAULT =
  /(gen_random_uuid|uuid_generate_v|now\(\)|clock_timestamp|statement_timestamp|transaction_timestamp|current_timestamp|nextval\(|random\()/i;

async function tablesWithColumns(client, schemas) {
  const { rows } = await client.query(
    `select n.nspname as schema, c.relname as name,
            json_agg(json_build_object('name', a.attname,
                                       'type', format_type(a.atttypid, a.atttypmod),
                                       'default', pg_get_expr(d.adbin, d.adrelid))
                     order by a.attnum) as columns
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
       left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where n.nspname = any($1) and c.relkind in ('r', 'p') and not c.relispartition
        and ${NOT_EXTENSION_MEMBER('pg_class', 'c.oid')}
      group by n.nspname, c.relname
      order by 1, 2`,
    [schemas],
  );
  return rows;
}

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

/**
 * Per-table row counts and content hashes.
 *
 * Options:
 *   rows            'all' | 'kept' | 'lost' - with `losesRowsWhere`, which rows
 *                   count: those no header declares lost, or only those.
 *   losesRowsWhere  boolean column names; a table that has one of them
 *                   splits its rows on it.
 *   excludeTables   'schema.table' values left out altogether (a table a
 *                   down script drops, whose rows do not come back).
 *   excludeColumns  'schema.table.column' values left out of the hash (a
 *                   value a header declares lost).
 *   excludeVolatileDefaults  leave out columns whose default is a fresh
 *                   identifier or a clock (a row loaded again gets new ones).
 *   onlyColumns     { 'schema.table': [column, ...] } - hash only these, where
 *                   given (the columns that existed at an earlier moment).
 */
export async function dataFingerprint(client, schemas, options = {}) {
  return withSessionSettings(
    client,
    { TimeZone: 'UTC', DateStyle: 'ISO, YMD', extra_float_digits: '3' },
    () => hashTables(client, schemas, options),
  );
}

/**
 * Runs `work` with session settings changed, and puts them back afterwards.
 * Back, not merely changed: a migration applied later on the same connection
 * renders timestamps into text and jsonb in the session's time zone (the
 * demonstration month's charge snapshots do), so a fingerprint that left the
 * session in UTC would make the migration it is checking write different
 * rows.
 */
export async function withSessionSettings(client, settings, work) {
  const names = Object.keys(settings);
  const { rows } = await client.query(
    `select name, current_setting(name) as value from unnest($1::text[]) as name`,
    [names],
  );
  for (const [name, value] of Object.entries(settings)) {
    await client.query(`select set_config($1, $2, false)`, [name, value]);
  }
  try {
    return await work();
  } finally {
    for (const row of rows) {
      await client.query(`select set_config($1, $2, false)`, [row.name, row.value]);
    }
  }
}

async function hashTables(client, schemas, options) {
  const {
    rows: which = 'all',
    losesRowsWhere = [],
    excludeTables = [],
    excludeColumns = [],
    excludeVolatileDefaults = false,
    onlyColumns = null,
  } = options;
  const excluded = new Set(excludeColumns);
  const excludedTables = new Set(excludeTables);
  const tables = {};
  for (const table of await tablesWithColumns(client, schemas)) {
    const key = `${table.schema}.${table.name}`;
    if (excludedTables.has(key)) continue;
    const allColumns = table.columns.map((column) => column.name);
    let columns = table.columns.filter((column) => !excluded.has(`${key}.${column.name}`));
    if (excludeVolatileDefaults) {
      columns = columns.filter((column) => !VOLATILE_DEFAULT.test(column.default ?? ''));
    }
    if (onlyColumns !== null && onlyColumns[key] !== undefined) {
      const allowed = new Set(onlyColumns[key]);
      columns = columns.filter((column) => allowed.has(column.name));
    }
    const splitOn = losesRowsWhere.filter((column) => allColumns.includes(column));
    let where = '';
    if (which !== 'all' && splitOn.length > 0) {
      const lost = splitOn.map((column) => `coalesce(${quoteIdent(column)}, false)`).join(' or ');
      where = which === 'lost' ? `where (${lost})` : `where not (${lost})`;
    } else if (which === 'lost') {
      where = 'where false';
    }
    const projection =
      columns.length === 0
        ? `''`
        : `(row(${columns.map((column) => `t.${quoteIdent(column.name)}`).join(', ')}))::text`;
    const { rows } = await client.query(
      `select count(*)::bigint as n,
              coalesce(md5(string_agg(r, E'\\n' order by r collate "C")), '') as h
         from (select ${projection} as r from ${quoteIdent(table.schema)}.${quoteIdent(table.name)} t ${where}) s`,
    );
    tables[key] = {
      count: Number(rows[0].n),
      hash: rows[0].h,
      columns: columns.map((column) => column.name),
    };
  }
  const hash = sha256(
    Object.entries(tables)
      .map(([key, value]) => `${key}:${value.count}:${value.hash}`)
      .join('\n'),
  );
  return { hash, tables };
}

/** Tables whose count or content differs between two data fingerprints. */
export function diffData(before, after) {
  const differences = [];
  const keys = new Set([...Object.keys(before.tables), ...Object.keys(after.tables)]);
  for (const key of [...keys].sort()) {
    const left = before.tables[key];
    const right = after.tables[key];
    if (left?.count === right?.count && left?.hash === right?.hash) continue;
    differences.push({
      table: key,
      before: left === undefined ? null : { count: left.count, hash: left.hash },
      after: right === undefined ? null : { count: right.count, hash: right.hash },
    });
  }
  return differences;
}

/** Row counts only, for a report. */
export function countsOf(fingerprint) {
  return Object.fromEntries(
    Object.entries(fingerprint.tables).map(([key, value]) => [key, value.count]),
  );
}

// ---------------------------------------------------------------------------
// The down/up check
// ---------------------------------------------------------------------------

async function appliedVersionsOf(client) {
  const { rows } = await client.query(
    `select to_regclass('supabase_migrations.schema_migrations') is not null as present`,
  );
  if (!rows[0]?.present) return null;
  const listed = await client.query(
    `select version from supabase_migrations.schema_migrations order by version`,
  );
  return listed.rows.map((row) => row.version);
}

async function inTransaction(client, sql) {
  await client.query('begin');
  try {
    await client.query(sql);
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  }
}

async function historyRow(client, version) {
  const { rows } = await client.query(
    `select to_jsonb(m) as row from supabase_migrations.schema_migrations m where version = $1`,
    [version],
  );
  return rows[0]?.row ?? null;
}

async function applyUp(client, step, savedHistory) {
  await client.query('begin');
  try {
    await client.query(readFileSync(step.migration.file, 'utf8'));
    const saved = savedHistory.get(step.migration.version);
    if (saved !== undefined && saved !== null) {
      // What `supabase db push` records, put back as it was: the same row.
      await client.query(
        `insert into supabase_migrations.schema_migrations
         select * from jsonb_populate_record(null::supabase_migrations.schema_migrations, $1)`,
        [saved],
      );
    }
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw new Error(
      `Applying ${step.migration.filename} again failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Runs the down scripts of the newest reversible run, applies the migrations
 * again, and compares. See the file comment for what "identical" means.
 *
 * Returns { status, k, versions, stoppedAt, refused, schema, keptData,
 * survivedDown, lostRows, elapsedMs }. `status` is:
 *   'passed'           everything the headers do not declare lost came back
 *                      identical;
 *   'refused'          a down script refused on this data (its own guard) -
 *                      the ones before it were applied again and the
 *                      database compared identical, which is still asserted;
 *   'nothing-to-check' the newest applied migration has no reversible down
 *                      script;
 *   'unknown-history'  the database has applied migrations this checkout
 *                      does not have, so the check does not touch it;
 *   'failed'           something differs.
 */
export async function downUpCheck(client, options = {}) {
  const started = Date.now();
  const log = options.log ?? (() => undefined);
  const migrations = options.migrations ?? listMigrations();
  const rollbacks = options.rollbacks ?? listRollbacks();
  const schemas = options.schemas ?? (await applicationSchemas(client));

  const appliedVersions = await appliedVersionsOf(client);
  if (appliedVersions !== null) {
    const known = new Set(migrations.map((migration) => migration.version));
    const unknown = appliedVersions.filter((version) => !known.has(version));
    if (unknown.length > 0) {
      return {
        status: 'unknown-history',
        k: 0,
        versions: [],
        unknownVersions: unknown,
        elapsedMs: Date.now() - started,
      };
    }
  }

  const plan = rollbackPlan({ migrations, rollbacks, appliedVersions });
  if (plan.run.length === 0) {
    return {
      status: 'nothing-to-check',
      k: 0,
      versions: [],
      stoppedAt: plan.stoppedAt,
      elapsedMs: Date.now() - started,
    };
  }

  const losesColumns = [...new Set(plan.run.flatMap((step) => step.rollback.header.losesColumns))];
  const losesRowsWhere = [
    ...new Set(plan.run.flatMap((step) => step.rollback.header.losesRowsWhere)),
  ];
  const losesTables = [...new Set(plan.run.flatMap((step) => step.rollback.header.losesTables))];
  const kept = {
    rows: 'kept',
    losesRowsWhere,
    excludeColumns: losesColumns,
    excludeTables: losesTables,
  };
  const lost = { rows: 'lost', losesRowsWhere, excludeVolatileDefaults: true };

  log(`down/up over ${plan.run.map((step) => step.migration.version).join(', ')}`);
  const schemaBefore = await schemaFingerprint(client, schemas);
  const keptBefore = await dataFingerprint(client, schemas, kept);
  const lostBefore = await dataFingerprint(client, schemas, lost);

  const savedHistory = new Map();
  if (appliedVersions !== null) {
    for (const step of plan.run) {
      savedHistory.set(step.migration.version, await historyRow(client, step.migration.version));
    }
  }

  const downed = [];
  let refused = null;
  for (const step of plan.run) {
    try {
      await inTransaction(client, step.rollback.sql);
      downed.push(step);
      log(`down ${step.migration.version} applied`);
    } catch (error) {
      refused = {
        version: step.migration.version,
        message: error instanceof Error ? error.message : String(error),
      };
      log(`down ${step.migration.version} refused: ${refused.message}`);
      break;
    }
  }

  let keptAfterDown = null;
  if (refused === null) {
    keptAfterDown = await dataFingerprint(client, schemas, kept);
  }

  for (const step of [...downed].reverse()) {
    await applyUp(client, step, savedHistory);
    log(`up ${step.migration.version} applied again`);
  }

  const schemaAfter = await schemaFingerprint(client, schemas);
  const keptAfter = await dataFingerprint(client, schemas, kept);
  const lostAfter = await dataFingerprint(client, schemas, lost);

  // On a copy restored from a dump, an expression a migration writes again
  // can come back with its parentheses elsewhere (sameWithoutParentheses);
  // the caller says whether that counts as the same.
  const allSchemaDiff = diffFingerprints(schemaBefore, schemaAfter);
  const schemaDiff = allSchemaDiff.filter(
    (difference) => !(options.parenthesesInsensitive === true && difference.parenthesesOnly),
  );
  const keptDiff = diffData(keptBefore, keptAfter);

  // The rows that were meant to survive the down scripts, compared on the
  // columns they still had at that moment, against the same rows at the end.
  // With the before/after comparison this shows they survived the down
  // scripts themselves, not merely that the migrations put them back.
  // The CLI's history is left out of this one comparison: each down script
  // removes its own row there, by design, and the before/after comparison
  // covers it.
  let survivedDown = null;
  if (keptAfterDown !== null) {
    const onlyColumns = Object.fromEntries(
      Object.entries(keptAfterDown.tables).map(([key, value]) => [key, value.columns]),
    );
    const keptAfterOnDownColumns = await dataFingerprint(client, schemas, {
      ...kept,
      onlyColumns,
    });
    const compared = Object.keys(keptAfterDown.tables).filter(
      (key) => !key.startsWith('supabase_migrations.'),
    );
    const downDiff = diffData(
      { tables: pick(keptAfterDown.tables, compared) },
      { tables: pick(keptAfterOnDownColumns.tables, compared) },
    );
    survivedDown = { equal: downDiff.length === 0, differences: downDiff };
  }

  const lostCountsBefore = countsOf(lostBefore);
  const lostCountsAfter = countsOf(lostAfter);
  const lostRows = {
    declared: losesRowsWhere,
    before: sumCounts(lostCountsBefore),
    after: sumCounts(lostCountsAfter),
    identicalAfterUp: diffData(lostBefore, lostAfter).length === 0,
  };

  const identical =
    schemaDiff.length === 0 &&
    keptDiff.length === 0 &&
    (survivedDown === null || survivedDown.equal);
  const status = !identical ? 'failed' : refused !== null ? 'refused' : 'passed';

  return {
    status,
    k: downed.length,
    versions: downed.map((step) => step.migration.version),
    planned: plan.run.map((step) => step.migration.version),
    stoppedAt: plan.stoppedAt,
    refused,
    declaredLoss: { columns: losesColumns, rowsWhere: losesRowsWhere, tables: losesTables },
    schema: {
      equal: schemaDiff.length === 0,
      before: schemaBefore.hash,
      after: schemaAfter.hash,
      differences: schemaDiff,
      parenthesesOnly: allSchemaDiff
        .filter((difference) => difference.parenthesesOnly)
        .map((difference) => difference.component),
    },
    keptData: {
      equal: keptDiff.length === 0,
      before: keptBefore.hash,
      after: keptAfter.hash,
      rows: sumCounts(countsOf(keptBefore)),
      differences: keptDiff,
    },
    survivedDown,
    lostRows,
    elapsedMs: Date.now() - started,
  };
}

function pick(object, keys) {
  return Object.fromEntries(keys.filter((key) => key in object).map((key) => [key, object[key]]));
}

function sumCounts(counts) {
  return Object.values(counts).reduce((total, value) => total + value, 0);
}

// ---------------------------------------------------------------------------
// Command line
// ---------------------------------------------------------------------------

/** Only this machine: the check rewrites the schema it is pointed at. */
export function assertLocalDatabase(connectionString) {
  const host = new URL(connectionString).hostname.toLowerCase();
  if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)) {
    throw new Error(
      `Refusing to run down scripts against "${host}": the check is for a local copy only.`,
    );
  }
}

async function main() {
  const url = process.argv[2];
  if (url === undefined) {
    process.stderr.write('usage: node scripts/db-rollback/rollback-check.mjs <postgres url>\n');
    process.exit(2);
  }
  assertLocalDatabase(url);
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const result = await downUpCheck(client, {
      log: (line) => process.stderr.write(`${line}\n`),
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exit(result.status === 'passed' || result.status === 'refused' ? 0 : 1);
  } finally {
    await client.end().catch(() => undefined);
  }
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}
