import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * The migrations directory, checked for the one property the test suite is
 * structurally unable to notice.
 *
 * `tests/helpers/database.ts` applies migrations by sorting filenames and
 * running each in turn. That is deterministic, so two files sharing a version
 * prefix both apply, in a stable order, and every suite passes. The Supabase
 * CLI does something different: it records each applied migration in
 * `supabase_migrations.schema_migrations`, keyed by the version prefix alone.
 * A duplicate version is a primary-key collision there, so the pair applies
 * cleanly on every developer machine and in CI, and fails the first time
 * anyone runs `supabase db push` at a hosted project.
 *
 * That failure would land on a Staging deploy, which is the worst place to
 * learn it, so it is held here instead. Found by inspection before the first
 * deploy rather than by the deploy itself: `20260910140000` had been used by
 * both `sos_assigned_event` and `sos_hourly_rate`.
 */

const MIGRATIONS_DIR = fileURLToPath(new URL('../../supabase/migrations', import.meta.url));

const FILENAME = /^(\d{14})_([a-z0-9]+(?:_[a-z0-9]+)*)\.sql$/;

function migrationFilenames(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b, 'en'));
}

describe('supabase/migrations', () => {
  it('has migrations to check', () => {
    /* Guards the rest of this file against a path change that would make every
       assertion below vacuously true. */
    expect(migrationFilenames().length).toBeGreaterThan(0);
  });

  it('names every migration <14-digit version>_<snake_case>.sql', () => {
    const wrong = migrationFilenames().filter((name) => !FILENAME.test(name));
    expect(wrong).toEqual([]);
  });

  it('never reuses a version prefix', () => {
    const owners = new Map<string, string[]>();
    for (const name of migrationFilenames()) {
      const version = FILENAME.exec(name)?.[1];
      if (version === undefined) continue;
      owners.set(version, [...(owners.get(version) ?? []), name]);
    }

    const collisions = [...owners.entries()]
      .filter(([, files]) => files.length > 1)
      .map(([version, files]) => `${version}: ${files.join(', ')}`);

    expect(collisions).toEqual([]);
  });

  it('applies in the same order whether sorted by filename or by version', () => {
    /* The harness sorts by filename and the CLI orders by version. Equal
       versions were the only way those two could disagree, but asserting the
       property directly means a future naming scheme cannot reintroduce the
       divergence some other way. */
    const names = migrationFilenames();
    const byVersion = [...names].sort((a, b) => {
      const left = FILENAME.exec(a)?.[1] ?? a;
      const right = FILENAME.exec(b)?.[1] ?? b;
      return left.localeCompare(right, 'en');
    });
    expect(byVersion).toEqual(names);
  });
});
