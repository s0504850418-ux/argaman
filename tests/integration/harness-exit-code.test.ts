import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * A failed test must fail the process, on the embedded server too.
 *
 * It did not. `embedded-postgres` loads `async-exit-hook`, which hooks
 * `beforeExit` with a fixed exit code of 0 and calls `process.exit(0)` after
 * its hooks — overriding the 1 Vitest had set. Every run on the embedded
 * server exited 0 with tests failing: local verification on every machine
 * without Docker, and CI's offline suite. (QA finding M1.)
 *
 * The harness now removes that hook (`tests/helpers/database.ts`). This proves
 * it the only way that means anything: a real Vitest process over the real
 * global setup, forced onto the embedded server, once with a probe that fails
 * and once with one that passes, reading the exit code the operating system
 * sees. On the old harness the failing probe exits 0 here.
 */

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CONFIG = fileURLToPath(
  new URL('../fixtures/harness-exit-code/vitest.config.ts', import.meta.url),
);
const VITEST = fileURLToPath(new URL('../../node_modules/vitest/vitest.mjs', import.meta.url));

function runProbe(probe: 'fail' | 'pass') {
  const result = spawnSync(process.execPath, [VITEST, 'run', '--config', CONFIG], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 240_000,
    env: {
      ...process.env,
      // The embedded path is the one that lost the code, so force it even
      // where this suite itself runs against a provided server, as in CI.
      TEST_DATABASE_URL: '',
      SUPABASE_DB_URL: '',
      ARGAMAN_EXIT_PROBE: probe,
      // A child of a Vitest run must not think it is a worker of this one.
      VITEST: '',
      VITEST_POOL_ID: '',
      VITEST_WORKER_ID: '',
    },
  });
  // eslint-disable-next-line no-control-regex
  const output = `${result.stdout}${result.stderr}`.replace(/\[[0-9;]*m/g, '');
  return { status: result.status, output };
}

describe('the process exit code, on the embedded server', () => {
  it('is 1 when a test fails', () => {
    const { status, output } = runProbe('fail');
    expect(output).toMatch(/Tests\s+1 failed \(1\)/);
    expect(status, output.slice(-2000)).toBe(1);
  }, 300_000);

  it('is 0 when every test passes', () => {
    const { status, output } = runProbe('pass');
    expect(output).toMatch(/Tests\s+1 passed \(1\)/);
    expect(status, output.slice(-2000)).toBe(0);
  }, 300_000);
});
