import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

/**
 * A self-contained Vitest run over the real database harness, for one purpose:
 * proving the process exit code survives the embedded server's shutdown.
 *
 * `tests/integration/harness-exit-code.test.ts` starts this config in a child
 * process, once with a probe that fails and once with one that passes, always
 * in embedded mode, and asserts the exit code. The probes use the `.probe.ts`
 * suffix so no project in the root config ever collects them.
 */

const here = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

const probe = process.env['ARGAMAN_EXIT_PROBE'] === 'pass' ? 'passes.probe.ts' : 'fails.probe.ts';

export default defineConfig({
  test: {
    root: here('.'),
    include: [probe],
    globalSetup: [here('../../helpers/global-database-setup.ts')],
    hookTimeout: 120_000,
    testTimeout: 60_000,
  },
});
