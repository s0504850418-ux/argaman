// Gives the fictional identities from supabase/seed.sql a password — on a local
// database only — and prints it once.
//
//   pnpm db:local-logins
//
// The seed itself creates no password, because the same file runs on
// `supabase db reset --linked` against Staging (QA finding H3). This is the
// explicit, local-only step that makes the seeded accounts usable on a
// developer's machine.
//
// Safety:
//   * refuses any database host that is not this machine;
//   * touches only the identities the seed creates, by their fixed ids and
//     their reserved .test addresses;
//   * writes no password anywhere: it takes ARGAMAN_LOCAL_PASSWORD when set,
//     otherwise generates a random one, and prints it to this terminal only.
//
// The database URL defaults to the local Supabase stack; LOCAL_DB_URL overrides
// it, for another local Postgres.

import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(new URL('../tests/package.json', import.meta.url));
const { Client } = require('pg');

export const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** The ids supabase/seed.sql gives its fictional identities, and nothing else. */
export const SEEDED_IDENTITY_IDS = [
  '00000000-0000-4000-8000-000000000001',
  '00000000-0000-4000-8000-000000000002',
  '00000000-0000-4000-8000-000000000003',
  '00000000-0000-4000-8000-000000000004',
  '00000000-0000-4000-8000-000000000005',
  '00000000-0000-4000-8000-000000000011',
  '00000000-0000-4000-8000-000000000012',
  '00000000-0000-4000-8000-000000000021',
  '00000000-0000-4000-8000-000000000022',
];

const MIN_PASSWORD_LENGTH = 12;

export function assertLocal(connectionString) {
  const host = new URL(connectionString).hostname.toLowerCase();
  if (!LOCAL_HOSTS.has(host)) {
    throw new Error(
      `Refusing to set passwords on "${host}": this command is for a database on this machine only.`,
    );
  }
}

export function choosePassword(fromEnvironment) {
  if (fromEnvironment !== undefined && fromEnvironment !== '') {
    if (fromEnvironment.length < MIN_PASSWORD_LENGTH) {
      throw new Error(`ARGAMAN_LOCAL_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters.`);
    }
    return fromEnvironment;
  }
  return randomBytes(18).toString('base64url');
}

/**
 * The schema pgcrypto is installed in, read from the database rather than
 * assumed. A Supabase project keeps it in `extensions`; a plain PostgreSQL that
 * ran the foundation migration may have it in `public`. Naming the wrong one
 * fails with "function extensions.gen_salt(unknown) does not exist", which is
 * what CI reported when the two disagreed.
 */
export async function pgcryptoSchema(client) {
  const { rows } = await client.query(
    `select n.nspname as schema
       from pg_extension e
       join pg_namespace n on n.oid = e.extnamespace
      where e.extname = 'pgcrypto'`,
  );
  const schema = rows[0]?.schema;
  if (schema === undefined) {
    throw new Error('pgcrypto is not installed on this database. Run `pnpm db:reset` first.');
  }
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) {
    throw new Error(`Refusing to use the schema name "${schema}" for pgcrypto.`);
  }
  return schema;
}

export async function setLocalLogins(connectionString, password) {
  assertLocal(connectionString);
  const client = new Client({ connectionString });
  await client.connect();
  try {
    const schema = await pgcryptoSchema(client);
    const { rows } = await client.query(
      `update auth.users
          set encrypted_password = ${schema}.crypt($1, ${schema}.gen_salt('bf')),
              updated_at = now()
        where id = any($2::uuid[])
          and email ~ '@(argaman|bakery|deli)\\.test$'
        returning email`,
      [password, SEEDED_IDENTITY_IDS],
    );
    return rows.map((row) => row.email).sort();
  } finally {
    await client.end();
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  const connectionString =
    process.env.LOCAL_DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
  try {
    const password = choosePassword(process.env.ARGAMAN_LOCAL_PASSWORD);
    const emails = await setLocalLogins(connectionString, password);
    if (emails.length === 0) {
      console.error('No seeded identities found. Run `pnpm db:reset` first.');
      process.exitCode = 1;
    } else {
      const lines = [
        'Local sign-in, for these seeded accounts:',
        ...emails.map((email) => `  ${email}`),
        `Password (shown once, not stored anywhere): ${password}`,
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
