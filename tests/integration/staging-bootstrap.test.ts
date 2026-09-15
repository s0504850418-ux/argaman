import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { SEED_SQL, createPool } from '../helpers/database.ts';
import {
  createAuthUser,
  createCustomer,
  createCustomerUser,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * QA finding H3: Staging must never come up with credentials anybody can read.
 *
 * `supabase/seed.sql` is the file `[db.seed]` names, so it runs on
 * `supabase db reset --linked` against Staging exactly as it runs locally. It
 * used to give all nine fictional identities — owner_admin among them — one
 * shared password written in the file.
 *
 * Proven here against the real schema: the seed creates identities that cannot
 * be signed into; the local-only logins command sets a password on a local
 * database and refuses any other host; and the owner_admin bootstrap script
 * attaches the role to an invited identity once, refusing everything else.
 */

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const BOOTSTRAP_SQL = fileURLToPath(
  new URL('../../supabase/bootstrap/owner-admin.sql', import.meta.url),
);
const LOCAL_LOGINS = fileURLToPath(new URL('../../scripts/local-logins.mjs', import.meta.url));

let pool: Pool;

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
});

afterAll(async () => {
  await truncateAll(pool);
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
});

function bootstrapWith(email: string, fullName: string): string {
  return readFileSync(BOOTSTRAP_SQL, 'utf8')
    .replace("'REPLACE_WITH_OWNER_EMAIL'", `'${email}'`)
    .replace("'REPLACE_WITH_OWNER_FULL_NAME'", `'${fullName}'`);
}

/** The schema pgcrypto is installed in: `extensions` on a Supabase project and in this fixture. */
async function pgcryptoSchemaOf(db: Pool): Promise<string> {
  const { rows } = await db.query<{ schema: string }>(
    `select n.nspname as schema from pg_extension e
       join pg_namespace n on n.oid = e.extnamespace where e.extname = 'pgcrypto'`,
  );
  return rows[0]!.schema;
}

function runLocalLogins(env: Record<string, string>) {
  const result = spawnSync(process.execPath, [LOCAL_LOGINS], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, ...env },
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe('the seed', () => {
  it('creates identities, and not one of them can be signed into', async () => {
    await pool.query(readFileSync(SEED_SQL, 'utf8'));

    const { rows } = await pool.query<{ total: number; with_password: number }>(
      `select count(*)::int as total,
              count(*) filter (where encrypted_password is not null)::int as with_password
         from auth.users`,
    );
    expect(rows[0]!.total).toBe(9);
    expect(rows[0]!.with_password).toBe(0);
  });

  it('contains nothing that could set a password, in any file config.toml seeds from', () => {
    const config = readFileSync(
      fileURLToPath(new URL('../../supabase/config.toml', import.meta.url)),
      'utf8',
    );
    const block = /\[db\.seed\][^[]*sql_paths = \[([^\]]*)\]/.exec(config)?.[1] ?? '';
    const paths = [...block.matchAll(/"([^"]+)"/g)].map((match) => match[1]!);
    expect(paths.length).toBeGreaterThan(0);

    for (const path of paths) {
      const sql = readFileSync(
        fileURLToPath(new URL(`../../supabase/${path}`, import.meta.url)),
        'utf8',
      )
        .split('\n')
        .filter((line) => !line.trimStart().startsWith('--'))
        .join('\n');
      expect(sql, path).not.toMatch(/crypt\s*\(/i);
      expect(sql, path).not.toMatch(/gen_salt/i);
      expect(sql, path).not.toMatch(/password\s*:=/i);
    }
  });
});

describe('local sign-in for the seeded accounts', () => {
  it('sets a password on a local database, for the seeded identities only', async () => {
    await pool.query(readFileSync(SEED_SQL, 'utf8'));
    const bystander = await createAuthUser(pool, 'real.person@example.test');

    const { status, output } = runLocalLogins({
      LOCAL_DB_URL: inject('databaseUrl'),
      ARGAMAN_LOCAL_PASSWORD: 'local-only-password-1',
    });
    expect(status, output).toBe(0);
    expect(output).toContain('owner@argaman.test');

    const schema = await pgcryptoSchemaOf(pool);
    const { rows } = await pool.query<{ id: string; signs_in: boolean | null }>(
      `select id, encrypted_password = ${schema}.crypt('local-only-password-1', encrypted_password) as signs_in
         from auth.users`,
    );
    const signsIn = new Map(rows.map((row) => [row.id, row.signs_in]));
    expect([...signsIn.values()].filter((value) => value === true)).toHaveLength(9);
    expect(signsIn.get(bystander)).toBeNull();
  });

  it('refuses a database that is not on this machine, before connecting to it', () => {
    const { status, output } = runLocalLogins({
      LOCAL_DB_URL:
        'postgresql://postgres:secret@db.rxupwboaoqxcndmhusiy.supabase.co:5432/postgres',
      ARGAMAN_LOCAL_PASSWORD: 'local-only-password-1',
    });
    expect(status).toBe(1);
    expect(output).toMatch(/Refusing to set passwords on "db\.rxupwboaoqxcndmhusiy\.supabase\.co"/);
  });

  it('refuses a short password rather than setting a weak one', () => {
    const { status, output } = runLocalLogins({
      LOCAL_DB_URL: inject('databaseUrl'),
      ARGAMAN_LOCAL_PASSWORD: 'short',
    });
    expect(status).toBe(1);
    expect(output).toMatch(/at least 12 characters/);
  });
});

describe('the owner_admin bootstrap', () => {
  it('attaches owner_admin to the invited identity, with an audit entry saying how', async () => {
    const authUserId = await createAuthUser(pool, 'Owner@Argaman.Example');

    await pool.query(bootstrapWith('owner@argaman.example', 'בעלת העסק'));

    const { rows } = await pool.query<{
      role: string;
      status: string;
      full_name: string;
      id: string;
    }>(
      `select id, role::text as role, status::text as status, full_name
         from public.employees where auth_user_id = $1`,
      [authUserId],
    );
    expect(rows).toEqual([
      expect.objectContaining({ role: 'owner_admin', status: 'active', full_name: 'בעלת העסק' }),
    ]);

    const audit = await pool.query<{
      action: string;
      entity_id: string;
      actor_type: string | null;
    }>(`select action, entity_id, actor_type::text as actor_type from public.audit_log`);
    expect(audit.rows).toEqual([
      { action: 'employee.bootstrapped', entity_id: rows[0]!.id, actor_type: null },
    ]);
  });

  it('refuses a second run for the same address, and changes nothing', async () => {
    await createAuthUser(pool, 'owner@argaman.example');
    await pool.query(bootstrapWith('owner@argaman.example', 'בעלת העסק'));

    await expect(pool.query(bootstrapWith('owner@argaman.example', 'מישהו אחר'))).rejects.toThrow(
      /already belongs to an employee/,
    );
    const { rows } = await pool.query<{ n: number }>(
      `select count(*)::int as n from public.employees`,
    );
    expect(rows[0]!.n).toBe(1);
  });

  it('refuses an address nobody invited', async () => {
    await expect(pool.query(bootstrapWith('nobody@argaman.example', 'אף אחד'))).rejects.toThrow(
      /No Supabase Auth user has the address/,
    );
  });

  it('refuses to run with its placeholders still in place', async () => {
    await expect(pool.query(readFileSync(BOOTSTRAP_SQL, 'utf8'))).rejects.toThrow(
      /Fill in the owner/,
    );
  });

  it('cannot turn a customer user into an administrator', async () => {
    const customerId = await createCustomer(pool, 'לקוח');
    const customer = await createCustomerUser(pool, customerId, 'primary_account_owner');
    const { rows } = await pool.query<{ email: string }>(
      `select email from auth.users where id = $1`,
      [customer.authUserId],
    );

    await expect(pool.query(bootstrapWith(rows[0]!.email, 'ניסיון'))).rejects.toThrow(
      /already belongs to a customer user/,
    );
    const employees = await pool.query<{ n: number }>(
      `select count(*)::int as n from public.employees`,
    );
    expect(employees.rows[0]!.n).toBe(0);
  });

  it('holds no credential of any kind', () => {
    const sql = readFileSync(BOOTSTRAP_SQL, 'utf8');
    expect(sql).not.toMatch(/crypt\s*\(|encrypted_password|service_role/i);
  });
});
