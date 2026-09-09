import type { TestProject } from 'vitest/node';

import { acquireDatabase, releaseDatabase } from './shared-database.ts';

/**
 * Vitest global setup for the `integration` and `permissions` projects.
 *
 * Provisions a real PostgreSQL, wipes it, and applies every migration from
 * zero. Nothing here is mocked: PRE_IMPLEMENTATION_CHECKLIST.md section 9
 * requires tenant isolation to be proven against real RLS policies running in
 * a real engine, because a simulated one proves nothing about production.
 *
 * Applying from zero on every run also gives the migration pipeline check for
 * free — a migration that only succeeds against an already-migrated database
 * fails here rather than in staging.
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const database = await acquireDatabase(project.name);

  project.provide('databaseUrl', database.connectionString);
  project.provide('databaseProvisioning', database.provisioning);

  return releaseDatabase;
}

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
    databaseProvisioning: 'provided' | 'embedded';
  }
}
