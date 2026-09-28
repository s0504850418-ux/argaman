import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

/** A file under tests/helpers/rn, where React Native is stood in for under Node. */
const rn = (name: string) => fileURLToPath(new URL(`./tests/helpers/rn/${name}`, import.meta.url));

/*
 * The native modules a field screen imports, all answered by one stub file
 * (round 2a item 0): the offline suite renders the real screens
 * (field-offline-screens.test.ts), and nothing below draws or touches a
 * device — each stub only records what the screen asked of it.
 */
const NATIVE_MODULES =
  /^(expo-router|@react-native-community\/netinfo|expo-file-system|lucide-react-native|expo-secure-store|expo-crypto|expo-constants|expo-notifications|expo-image-picker|expo-image-manipulator|expo-document-picker|expo-sqlite|react-native-safe-area-context)$/;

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
    /*
     * Test files run one at a time.
     *
     * The database-backed suites truncate between cases, so two files running
     * at once wipe each other's fixtures mid-test — which surfaces as a
     * wrong-looking authorization failure rather than as the plumbing problem
     * it is. Vitest only accepts this at the root, not per project, and the
     * run is dominated by starting PostgreSQL rather than by the tests, so
     * serialising costs little.
     */
    fileParallelism: false,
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
        },
      },
      {
        extends: true,
        resolve: {
          alias: [
            // The phone's encrypted store and its camera, before the app's own
            // `@/` prefix claims them.
            { find: /^@\/lib\/sqlite-store$/, replacement: rn('native-stubs.ts') },
            { find: /^@\/lib\/photos$/, replacement: rn('native-stubs.ts') },
            {
              find: /^@\//,
              replacement: fileURLToPath(new URL('./apps/mobile-app/src/', import.meta.url)),
            },
            { find: /^react-native$/, replacement: rn('react-native.ts') },
            {
              find: /^@react-native-community\/datetimepicker$/,
              replacement: rn('datetimepicker.ts'),
            },
            { find: NATIVE_MODULES, replacement: rn('native-stubs.ts') },
          ],
        },
        test: {
          name: 'offline',
          environment: 'node',
          include: ['tests/offline/**/*.test.ts'],
          /*
           * The offline suite runs the real sync engine against the real API
           * and a real database, so it needs one of its own. Section 9 asks
           * about behaviour that only exists where the two meet — a queued
           * change colliding with an online edit is not a question a stubbed
           * server can answer.
           */
          globalSetup: ['tests/helpers/global-database-setup.ts'],
          hookTimeout: 120_000,
          testTimeout: 60_000,
        },
      },
    ],
  },
});
