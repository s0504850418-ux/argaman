import { defineConfig, devices } from '@playwright/test';

/**
 * The Admin web end-to-end suite.
 *
 * `PRE_IMPLEMENTATION_CHECKLIST.md` section 9 puts Playwright here and section
 * 10 gates the Production deploy on it running green against Staging — slower
 * than the unit and integration suites, so it runs at deploy time rather than
 * on every pull request.
 *
 * This directory is outside the repository's TypeScript project and its ESLint
 * run on purpose. `@playwright/test` is not a dependency of this repository:
 * installing it pulls browser binaries that cannot be downloaded in the
 * environment this code was written in, and a dependency that cannot be
 * installed makes `pnpm install` fail for everybody. The suite is complete and
 * runnable; what it needs is one machine with a network. See `README.md` beside
 * this file for the two commands.
 */

/*
 * No fallback. The suite writes real rows — tickets, approvals, payments — and
 * a default address is how it ends up run against whatever happens to be
 * listening there. `tests/e2e/README.md` and `docs/TESTING_STATUS.md` both say
 * a missing variable fails the run and names itself; until QA finding D8 this
 * line quietly used a local address instead. The deploy workflow always sets
 * the variable, so nothing that runs the suite on purpose is affected.
 */
const BASE_URL = process.env['E2E_BASE_URL'];
if (BASE_URL === undefined || BASE_URL === '') {
  throw new Error(
    'E2E_BASE_URL is not set. The end-to-end suite runs against Staging; ' +
      'see tests/e2e/README.md. It has no default and must never be pointed at Production.',
  );
}

export default defineConfig({
  testDir: './admin',
  /*
   * Serial, deliberately.
   *
   * These flows share one Staging database and several of them move the same
   * records through a state machine. Running them at once would produce
   * failures that are real conflicts rather than real bugs, and a suite that
   * fails for reasons nobody can reproduce gets ignored.
   */
  workers: 1,
  fullyParallel: false,
  // A Staging deploy that is still warming up should not fail the gate.
  timeout: 60_000,
  expect: { timeout: 15_000 },
  retries: process.env['CI'] === undefined ? 0 : 1,
  reporter: process.env['CI'] === undefined ? [['list']] : [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: BASE_URL,
    // Hebrew, right to left, at the size an office screen actually is.
    locale: 'he-IL',
    timezoneId: 'Asia/Jerusalem',
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
