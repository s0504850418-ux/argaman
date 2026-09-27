import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, inject, it } from 'vitest';
import { Client } from 'pg';

import { MIGRATIONS_DIR, SEED_SQL, applySchema, scratchDatabaseName } from '../helpers/database.ts';

/**
 * QA low finding 3, proven on the platform it was about.
 *
 * The first attempt (20260915110000) moved an extension with `alter extension
 * … set schema`, guarded by ownership. On a Supabase project the `postgres`
 * role never owns an extension — the platform creates it as `supabase_admin` —
 * so the guard was false and nothing moved. CI on the real Supabase image
 * showed `btree_gist` still in `public` after every migration, and the seeded
 * accounts' password helper failed with "function extensions.gen_salt(unknown)
 * does not exist".
 *
 * The second migration (20260915120000) drops `btree_gist` and creates it
 * again in `extensions`, which is what a non-superuser may do there, and puts
 * the one dependent constraint back. These cases run that migration against a
 * database shaped the way a Supabase project is before it: the extension in
 * `public`, put there by drop-and-create — the only way a non-superuser can
 * arrange it, so the same statements run in CI on the Supabase image and here
 * on the embedded server. Ownership of the extension is the one thing this
 * suite cannot vary; CI's database job is the proof of that half.
 */

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const MIGRATION = path.join(
  MIGRATIONS_DIR,
  '20260915120000_btree_gist_recreated_in_extensions.sql',
);
const LOCAL_LOGINS = path.join(REPO_ROOT, 'scripts', 'local-logins.mjs');
const CONSTRAINT = 'site_plans_no_overlapping_versions';
const LATER_CONSTRAINT = 'site_contract_terms_no_overlapping_versions';
const LATEST_CONSTRAINT = 'customer_payment_terms_no_overlapping_versions';
const CONSTRAINT_DEFINITION =
  /^EXCLUDE USING gist \(site_id WITH =, daterange\(valid_from, valid_to, '\[\)'(::text)?\) WITH &&\)$/;
const CONSTRAINT_BODY =
  /exclude using gist \(\s*site_id with =,\s*daterange\(valid_from, valid_to, '\[\)'\) with &&\s*\)/;

function onSameServer(databaseName: string, base = inject('databaseUrl')): string {
  const url = new URL(base);
  url.pathname = `/${databaseName}`;
  return url.toString();
}

async function freshDatabase(): Promise<string> {
  const name = scratchDatabaseName(randomUUID().replace(/-/g, '').slice(0, 12));
  const admin = new Client({ connectionString: onSameServer('postgres') });
  await admin.connect();
  try {
    await admin.query(`create database ${name}`);
  } finally {
    await admin.end();
  }
  return name;
}

async function extensionSchema(client: Client, extname: string): Promise<string | null> {
  const { rows } = await client.query<{ schema: string }>(
    `select n.nspname as schema from pg_extension e
       join pg_namespace n on n.oid = e.extnamespace where e.extname = $1`,
    [extname],
  );
  return rows[0]?.schema ?? null;
}

async function constraintDefinition(client: Client): Promise<string | null> {
  const { rows } = await client.query<{ definition: string }>(
    `select pg_get_constraintdef(oid) as definition from pg_constraint
      where conrelid = 'public.site_plans'::regclass and conname = $1`,
    [CONSTRAINT],
  );
  return rows[0]?.definition ?? null;
}

/** The schemas of the operator classes the constraint's index is built on. */
async function constraintOpclassSchemas(
  client: Client,
  table = 'public.site_plans',
  name = CONSTRAINT,
): Promise<string[]> {
  const { rows } = await client.query<{ schema: string }>(
    `select distinct n.nspname as schema
       from pg_constraint c
       join pg_index i on i.indexrelid = c.conindid
       join unnest(i.indclass) as oc(opclass) on true
       join pg_opclass o on o.oid = oc.opclass
       join pg_namespace n on n.oid = o.opcnamespace
      where c.conrelid = $2::regclass and c.conname = $1
      order by 1`,
    [name, table],
  );
  return rows.map((row) => row.schema);
}

/**
 * The state a Supabase project is in before the migration: the extension in
 * `public`, created there by the foundation migration. Arranged with the same
 * statements the migration itself uses, because `alter extension … set
 * schema` is exactly what a non-superuser cannot run on that platform.
 */
async function putBtreeGistBackInPublic(client: Client): Promise<void> {
  // Exclusion constraints added after that migration (2026-09-27: a site's
  // contract terms, DECISIONS.md section 37, and a customer's payment terms)
  // did not exist when it ran, so the state it ran against has only the
  // plans' constraint on btree_gist.
  await client.query(
    `alter table public.customer_payment_terms drop constraint if exists ${LATEST_CONSTRAINT}`,
  );
  await client.query(
    `alter table public.site_contract_terms drop constraint if exists ${LATER_CONSTRAINT}`,
  );
  await client.query(`alter table public.site_plans drop constraint if exists ${CONSTRAINT}`);
  await client.query('drop extension if exists btree_gist');
  await client.query('create extension btree_gist with schema public');
  await client.query(
    `alter table public.site_plans add constraint ${CONSTRAINT}
       exclude using gist (site_id with =, daterange(valid_from, valid_to, '[)') with &&)`,
  );
}

describe('the migration that recreates btree_gist in extensions', () => {
  const sql = readFileSync(MIGRATION, 'utf8');
  // The statements alone: the header explains what the earlier attempt did.
  const statements = sql
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n');

  it('never relies on owning the extension, and never drops anything by cascade', () => {
    expect(statements).not.toMatch(/alter\s+extension/i);
    expect(statements).not.toMatch(/cascade/i);
    expect(statements).toMatch(/drop extension if exists btree_gist;/);
    expect(statements).toMatch(/create extension btree_gist with schema extensions;/);
    // The constraint it puts back is the one the plans migration defined.
    const plans = readFileSync(path.join(MIGRATIONS_DIR, '20260909100200_plans.sql'), 'utf8');
    expect(sql).toMatch(CONSTRAINT_BODY);
    expect(plans).toMatch(CONSTRAINT_BODY);
  });

  it('moves it out of public on a database shaped like a Supabase project, and again on a second run', async () => {
    const name = await freshDatabase();
    await applySchema(onSameServer(name), inject('databaseProvisioning'));

    const client = new Client({ connectionString: onSameServer(name) });
    await client.connect();
    try {
      // After every migration, on any server: where it belongs.
      expect(await extensionSchema(client, 'btree_gist')).toBe('extensions');

      await putBtreeGistBackInPublic(client);
      expect(await extensionSchema(client, 'btree_gist')).toBe('public');
      expect(await constraintOpclassSchemas(client)).toContain('public');

      await client.query(sql);

      expect(await extensionSchema(client, 'btree_gist')).toBe('extensions');
      expect(await constraintDefinition(client)).toMatch(CONSTRAINT_DEFINITION);
      const schemas = await constraintOpclassSchemas(client);
      expect(schemas).toContain('extensions');
      expect(schemas).not.toContain('public');

      // Running it again changes nothing and breaks nothing.
      await client.query(sql);
      expect(await extensionSchema(client, 'btree_gist')).toBe('extensions');
      expect(await constraintDefinition(client)).toMatch(CONSTRAINT_DEFINITION);

      // The later constraints build on the relocated extension, as the
      // migrations that added them do on every environment.
      await client.query(
        `alter table public.site_contract_terms add constraint ${LATER_CONSTRAINT}
           exclude using gist (site_id with =, daterange(valid_from, valid_to, '[)') with &&)`,
      );
      await client.query(
        `alter table public.customer_payment_terms add constraint ${LATEST_CONSTRAINT}
           exclude using gist (customer_id with =, daterange(valid_from, valid_to, '[)') with &&)`,
      );
    } finally {
      await client.end();
    }
  }, 180_000);

  it('builds the contract terms constraint on btree_gist in extensions, on a database made fresh from every migration', async () => {
    // DECISIONS.md section 37: site_contract_terms (20260927100100) is the
    // second exclusion constraint on btree_gist. On a database built from
    // nothing, its operator classes must come from `extensions`, never
    // `public` — the state the 20260915120000 migration exists to reach.
    const name = await freshDatabase();
    await applySchema(onSameServer(name), inject('databaseProvisioning'));
    const client = new Client({ connectionString: onSameServer(name) });
    await client.connect();
    try {
      expect(await extensionSchema(client, 'btree_gist')).toBe('extensions');
      const schemas = await constraintOpclassSchemas(
        client,
        'public.site_contract_terms',
        LATER_CONSTRAINT,
      );
      expect(schemas).toContain('extensions');
      expect(schemas).not.toContain('public');
    } finally {
      await client.end();
    }
  }, 180_000);

  it('builds the payment terms constraint on btree_gist in extensions, on a database made fresh from every migration', async () => {
    // customer_payment_terms (20260927500000) is the third exclusion
    // constraint on btree_gist, same reasoning as site_contract_terms above.
    const name = await freshDatabase();
    await applySchema(onSameServer(name), inject('databaseProvisioning'));
    const client = new Client({ connectionString: onSameServer(name) });
    await client.connect();
    try {
      expect(await extensionSchema(client, 'btree_gist')).toBe('extensions');
      const schemas = await constraintOpclassSchemas(
        client,
        'public.customer_payment_terms',
        LATEST_CONSTRAINT,
      );
      expect(schemas).toContain('extensions');
      expect(schemas).not.toContain('public');
    } finally {
      await client.end();
    }
  }, 180_000);

  it('leaves the constraint built on the relocated extension in the suite database', async () => {
    const client = new Client({ connectionString: inject('databaseUrl') });
    await client.connect();
    try {
      expect(await extensionSchema(client, 'btree_gist')).toBe('extensions');
      expect(await extensionSchema(client, 'pgcrypto')).toBe('extensions');
      expect(await constraintDefinition(client)).toMatch(CONSTRAINT_DEFINITION);
      const schemas = await constraintOpclassSchemas(client);
      expect(schemas).toContain('extensions');
      expect(schemas).not.toContain('public');
    } finally {
      await client.end();
    }
  });
});

describe('the seeded accounts password helper', () => {
  it('finds pgcrypto wherever it is, public included', async () => {
    const name = await freshDatabase();
    await applySchema(onSameServer(name), inject('databaseProvisioning'));

    const client = new Client({ connectionString: onSameServer(name) });
    await client.connect();
    try {
      await client.query(readFileSync(SEED_SQL, 'utf8'));
      // A plain PostgreSQL that installed pgcrypto without a schema clause.
      await client.query('drop extension if exists pgcrypto');
      await client.query('create extension pgcrypto with schema public');

      const run = spawnSync(process.execPath, [LOCAL_LOGINS], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 60_000,
        env: {
          ...process.env,
          LOCAL_DB_URL: onSameServer(name),
          ARGAMAN_LOCAL_PASSWORD: 'local-only-password-2',
        },
      });
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);

      const { rows } = await client.query<{ n: number }>(
        `select count(*)::int as n from auth.users
            where encrypted_password = public.crypt('local-only-password-2', encrypted_password)`,
      );
      expect(rows[0]!.n).toBe(9);
    } finally {
      await client.end();
    }
  }, 180_000);
});
