import { defineConfig } from 'vitest/config';

/**
 * Test projects map 1:1 onto the gates in PRE_IMPLEMENTATION_CHECKLIST.md §9.
 *
 *   unit        — pure business logic (pricing, overage, visit generation,
 *                 plan versioning, state-machine validators). No I/O.
 *   statemachine— exhaustive transition coverage per STATE_MACHINES.md:
 *                 every listed transition succeeds, every unlisted one is
 *                 rejected.
 *   integration — runs against a real ephemeral Postgres with the real
 *                 migrations and real RLS policies applied. Never mocked.
 *   permissions — data-driven from PERMISSION_MATRIX.md: positive, negative
 *                 and cross-tenant case per role x resource x action.
 *   offline     — the OFFLINE_SYNC_SPEC.md §9 scenario harness.
 */
export default defineConfig({
  test: {
    globals: true,
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          environment: 'node',
          include: ['packages/*/src/**/*.test.ts', 'tests/unit/**/*.test.ts'],
        },
      },
      {
        extends: true,
        test: {
          name: 'statemachine',
          environment: 'node',
          include: ['tests/state-machines/**/*.test.ts'],
        },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          environment: 'node',
          include: ['tests/integration/**/*.test.ts'],
          globalSetup: ['tests/helpers/global-database-setup.ts'],
          hookTimeout: 120_000,
          testTimeout: 60_000,
          // A shared database with RLS session state cannot be driven from
          // several worker processes at once without cross-talk.
          fileParallelism: false,
        },
      },
      {
        extends: true,
        test: {
          name: 'permissions',
          environment: 'node',
          include: ['tests/permissions/**/*.test.ts'],
          globalSetup: ['tests/helpers/global-database-setup.ts'],
          hookTimeout: 120_000,
          testTimeout: 60_000,
          fileParallelism: false,
        },
      },
      {
        extends: true,
        test: {
          name: 'offline',
          environment: 'node',
          include: ['tests/offline/**/*.test.ts'],
          hookTimeout: 60_000,
          testTimeout: 30_000,
        },
      },
    ],
  },
});
