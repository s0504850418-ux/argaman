import { randomUUID } from 'node:crypto';

import { describe, expect, inject, it } from 'vitest';
import { Client } from 'pg';

import {
  SCRATCH_DATABASE_PREFIX,
  applySchema,
  assertSupabaseSurface,
  scratchDatabaseName,
  scratchNamesAmong,
} from '../helpers/database.ts';
import type { DatabaseProvisioning } from '../helpers/database.ts';

/**
 * The harness, held to what CI needs of it.
 *
 * GitHub Actions' first run of this suite failed before a single test: every
 * migration touching `auth.users` stopped at `schema "auth" does not exist`.
 * CI runs against `supabase start` (provisioning `provided`), and each Vitest
 * project gets a brand-new database on that server. A brand-new database is
 * cloned from `template1`; Supabase keeps its `auth` schema in the `postgres`
 * database; and the Supabase bootstrap was applied to embedded databases only.
 * Locally, where provisioning is always `embedded`, nothing could notice.
 *
 * So the step that broke is exercised here on whichever server this run has —
 * a fresh database, the schema applied as `provided` — and the check that now
 * guards it is shown to refuse a database with no `auth`.
 *
 * The databases made here are not dropped here. A `DROP DATABASE` at the end of
 * a long run forces a checkpoint of the whole server and waits on every backend,
 * and under load it outran the hook timeout (QA finding M7). They go with the
 * embedded server, or are swept by the next run on a provided one — see
 * `SCRATCH_DATABASE_PREFIX` in the harness.
 */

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

describe('a scratch database', () => {
  it('is named so the sweep can find it, and nothing else', () => {
    expect(scratchDatabaseName('0123456789ab')).toBe(`${SCRATCH_DATABASE_PREFIX}0123456789ab`);
    expect(() => scratchDatabaseName('production')).toThrow(/Not a scratch database name/);
    expect(() => scratchDatabaseName('0123456789ab; drop database postgres')).toThrow();
  });

  it('is the only kind of database the sweep would ever drop', async () => {
    const admin = new Client({ connectionString: onSameServer('postgres') });
    await admin.connect();
    try {
      const selected = await scratchNamesAmong(admin, [
        'argaman_probe_0123456789ab',
        'argaman_probe_production',
        'argaman_probe_0123456789ab_backup',
        'argaman_test_integration',
        'postgres',
        'template1',
        'Argaman_Probe_0123456789ab',
      ]);
      expect(selected).toEqual(['argaman_probe_0123456789ab']);
    } finally {
      await admin.end();
    }
  });
});

describe('a brand-new database', () => {
  it('has no auth schema of its own, on any server — which is why the bootstrap is not optional', async () => {
    const name = await freshDatabase();
    const client = new Client({ connectionString: onSameServer(name) });
    await client.connect();
    try {
      const { rows } = await client.query<{ present: boolean }>(
        `select exists (select 1 from pg_namespace where nspname = 'auth') as present`,
      );
      expect(rows[0]?.present).toBe(false);

      await expect(assertSupabaseSurface(client, 'provided')).rejects.toThrow(
        /auth_schema, auth_users, auth_uid/,
      );
    } finally {
      await client.end();
    }
  });

  for (const provisioning of ['provided', 'embedded'] as const satisfies DatabaseProvisioning[]) {
    it(`takes every migration from zero when provisioned as ${provisioning}`, async () => {
      const name = await freshDatabase();

      await applySchema(onSameServer(name), provisioning);

      const client = new Client({ connectionString: onSameServer(name) });
      await client.connect();
      try {
        await assertSupabaseSurface(client, provisioning);
        const { rows } = await client.query<{ organizations: boolean; leads: boolean }>(
          `select to_regclass('public.customers') is not null as organizations,
                  to_regclass('public.lead_import_runs') is not null as leads`,
        );
        // The first migration that needs auth, and the latest one.
        expect(rows[0]).toEqual({ organizations: true, leads: true });
      } finally {
        await client.end();
      }
    }, 120_000);
  }
});
