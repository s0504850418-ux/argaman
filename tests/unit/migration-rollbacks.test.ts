import { readdirSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  AWAITING_DOWN_SCRIPT,
  MIGRATIONS_DIR,
  ROLLBACK_CUTOFF_VERSION,
  assertLocalDatabase,
  checkablePrefix,
  listMigrations,
  listRollbacks,
  parseRollbackHeader,
  rollbackPlan,
} from '../../scripts/db-rollback/rollback-check.mjs';

/**
 * Doc 2 section 19.19 asks for a forward-fix / rollback strategy. The
 * strategy (docs/RELEASE.md section 3.7): forward-fix stays the default, and
 * every migration from ROLLBACK_CUTOFF_VERSION on carries a down script in
 * supabase/rollbacks/ that says, in a header, whether it is reversible and
 * what it costs. This file holds the directory to that rule; whether the
 * scripts really undo their migrations is proven against a database in
 * tests/integration/migration-rollbacks.test.ts and on a restored copy of
 * Staging by the restore drill.
 */

const migrations = listMigrations();
const rollbacks = listRollbacks();
const afterCutoff = migrations.filter(
  (migration) => migration.version !== null && migration.version >= ROLLBACK_CUTOFF_VERSION,
);

describe('the rollback cutoff', () => {
  it('names a migration that exists, so the rule cannot silently cover nothing', () => {
    expect(migrations.map((migration) => migration.version)).toContain(ROLLBACK_CUTOFF_VERSION);
    expect(afterCutoff.length).toBeGreaterThanOrEqual(2);
  });
});

describe('supabase/rollbacks', () => {
  it('has a down script for every migration from the cutoff on, except those listed as awaiting one', () => {
    const covered = new Set(rollbacks.map((rollback) => rollback.filename));
    const missing = afterCutoff
      .filter((migration) => !covered.has(migration.filename.replace(/\.sql$/, '.down.sql')))
      .filter((migration) => !((migration.version ?? '') in AWAITING_DOWN_SCRIPT))
      .map((migration) => migration.filename);
    expect(
      missing,
      'Each needs supabase/rollbacks/<version>_<name>.down.sql - reversible, or forward-fix-only with its reason (docs/RELEASE.md section 3.7).',
    ).toEqual([]);
  });

  it('lists as awaiting only versions past the cutoff that still have no down script', () => {
    const withScript = new Set(rollbacks.map((rollback) => rollback.version));
    for (const version of Object.keys(AWAITING_DOWN_SCRIPT)) {
      expect(version >= ROLLBACK_CUTOFF_VERSION, version).toBe(true);
      expect(withScript.has(version), `${version} has its down script: delete its line`).toBe(
        false,
      );
    }
  });

  it('names every down script after a migration that exists', () => {
    const names = new Set(migrations.map((migration) => migration.filename));
    const orphans = rollbacks
      .filter((rollback) => !names.has(rollback.filename.replace(/\.down\.sql$/, '.sql')))
      .map((rollback) => rollback.filename);
    expect(orphans).toEqual([]);
  });

  it('gives every down script a header: what it undoes, its policy, and a reason where it is forward-fix only', () => {
    for (const rollback of rollbacks) {
      const { header } = rollback;
      expect(header.rollbackOf, rollback.filename).toBe(
        rollback.filename.replace(/\.down\.sql$/, '.sql'),
      );
      expect(['reversible', 'forward-fix-only'], rollback.filename).toContain(header.policy);
      if (header.policy === 'forward-fix-only') {
        expect(header.reason, rollback.filename).toBeTruthy();
        // Run by mistake, it says why and changes nothing.
        expect(rollback.sql, rollback.filename).toMatch(/raise exception/i);
        expect(rollback.sql, rollback.filename).not.toMatch(
          /^\s*(drop|alter|delete|update|insert|truncate)\b/im,
        );
      }
      for (const column of header.losesColumns) {
        expect(column, rollback.filename).toMatch(/^[a-z_]+\.[a-z_0-9]+\.[a-z_0-9]+$/);
      }
      for (const table of header.losesTables) {
        expect(table, rollback.filename).toMatch(/^[a-z_]+\.[a-z_0-9]+$/);
      }
      for (const column of header.losesRowsWhere) {
        expect(column, rollback.filename).toMatch(/^[a-z_][a-z_0-9]*$/);
      }
    }
  });

  it('makes every reversible down script remove its own row from the CLI history', () => {
    for (const rollback of rollbacks.filter((entry) => entry.header.policy === 'reversible')) {
      expect(rollback.sql, rollback.filename).toContain(
        `delete from supabase_migrations.schema_migrations where version = '${rollback.version!}'`,
      );
    }
  });

  it('keeps every down script inside WIN1255, the local test database encoding', () => {
    // Hebrew, ASCII and the few typographic marks WIN1255 has; a "->" arrow
    // written as a Unicode arrow breaks every local database test.
    for (const rollback of rollbacks) {
      const outside = [...rollback.sql].filter(
        (character) => character.charCodeAt(0) >= 0x80 && !/[֐-׿—–§₪]/.test(character),
      );
      expect(outside, rollback.filename).toEqual([]);
    }
  });

  it('never puts a down script where the Supabase CLI would apply it', () => {
    expect(readdirSync(MIGRATIONS_DIR).filter((name) => name.endsWith('.down.sql'))).toEqual([]);
  });
});

describe('the check as a command', () => {
  it('runs down scripts only against a database on this machine', () => {
    expect(() =>
      assertLocalDatabase('postgresql://postgres:x@127.0.0.1:54322/postgres'),
    ).not.toThrow();
    expect(() => assertLocalDatabase('postgresql://postgres:x@localhost/postgres')).not.toThrow();
    expect(() =>
      assertLocalDatabase(
        'postgresql://postgres.rxupwboaoqxcndmhusiy:x@aws-0-eu-central-1.pooler.supabase.com:5432/postgres',
      ),
    ).toThrow(/Refusing to run down scripts/);
    expect(() =>
      assertLocalDatabase('postgresql://postgres:x@db.rxupwboaoqxcndmhusiy.supabase.co/postgres'),
    ).toThrow(/Refusing to run down scripts/);
  });
});

describe('the header parser', () => {
  it('reads the leading key lines and stops at the first other line', () => {
    const header = parseRollbackHeader(
      [
        '-- rollback-of: 20990101000000_x.sql',
        '-- policy: forward-fix-only',
        '-- reason: drops a column whose values cannot come back',
        '-- loses-column: public.t.c',
        '--',
        '-- policy: reversible',
      ].join('\n'),
    );
    expect(header).toEqual({
      rollbackOf: '20990101000000_x.sql',
      policy: 'forward-fix-only',
      reason: 'drops a column whose values cannot come back',
      losesColumns: ['public.t.c'],
      losesRowsWhere: [],
      losesTables: [],
      refusesWhen: [],
    });
  });

  it('refuses a key it does not know, rather than ignoring a claim', () => {
    expect(() => parseRollbackHeader('-- keeps: everything')).toThrow(/Unknown rollback header/);
  });
});

describe('the rollback plan', () => {
  const file = (version: string) => ({
    file: `${version}.sql`,
    filename: `${version}_m.sql`,
    version,
    name: 'm',
  });
  const down = (version: string, policy: string) => ({
    ...file(version),
    filename: `${version}_m.down.sql`,
    sql: '',
    header: {
      rollbackOf: `${version}_m.sql`,
      policy,
      reason: policy === 'forward-fix-only' ? 'why' : null,
      losesColumns: [],
      losesRowsWhere: [],
      losesTables: [],
      refusesWhen: [],
    },
  });

  it('takes the newest run of reversible migrations, newest first, and says where it stops', () => {
    const plan = rollbackPlan({
      migrations: [file('20990101000001'), file('20990101000002'), file('20990101000003')],
      rollbacks: [down('20990101000002', 'reversible'), down('20990101000003', 'reversible')],
    });
    expect(plan.run.map((step) => step.migration.version)).toEqual([
      '20990101000003',
      '20990101000002',
    ]);
    expect(plan.stoppedAt).toEqual({ version: '20990101000001', reason: 'no down script' });
  });

  it('stops at a forward-fix-only migration, naming its reason', () => {
    const plan = rollbackPlan({
      migrations: [file('20990101000001'), file('20990101000002')],
      rollbacks: [down('20990101000001', 'reversible'), down('20990101000002', 'forward-fix-only')],
    });
    expect(plan.run).toEqual([]);
    expect(plan.stoppedAt).toEqual({
      version: '20990101000002',
      reason: 'forward-fix only: why',
    });
  });

  it('only counts migrations the database lists as applied, when it has a list', () => {
    const plan = rollbackPlan({
      migrations: [file('20990101000001'), file('20990101000002')],
      rollbacks: [down('20990101000001', 'reversible'), down('20990101000002', 'reversible')],
      appliedVersions: ['20990101000001'],
    });
    expect(plan.run.map((step) => step.migration.version)).toEqual(['20990101000001']);
  });

  it('reaches this checkout past the cutoff, up to the first migration still awaiting its down script', () => {
    const prefix = checkablePrefix(migrations);
    const plan = rollbackPlan({ migrations: prefix, rollbacks });
    if (plan.run.length > 0) {
      expect(plan.run.at(-1)!.migration.version! >= ROLLBACK_CUTOFF_VERSION).toBe(true);
    } else {
      // The newest migration is itself a barrier - since 20260927495000, a
      // security control whose down script refuses (docs/RELEASE.md section
      // 3.8). Nothing can be rolled back on a database that has it; the plan
      // must say so rather than stop anywhere else.
      expect(plan.stoppedAt?.version).toBe(prefix.at(-1)?.version);
      expect(plan.stoppedAt?.reason).toMatch(/^forward-fix only: /);
    }
    // Either way, reversible down scripts past the cutoff exist for the
    // integration suite to take down and up, each run on a database built to
    // its newest migration.
    const reversible = rollbacks.filter(
      (rollback) =>
        rollback.header.policy === 'reversible' &&
        (rollback.version ?? '') >= ROLLBACK_CUTOFF_VERSION,
    );
    expect(reversible.length).toBeGreaterThanOrEqual(1);
  });
});
