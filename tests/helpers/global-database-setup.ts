import type { TestProject } from 'vitest/node';

import { applySchema, provisionDatabase, resetSchema } from './database.ts';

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
  const database = await provisionDatabase();

  try {
    await resetSchema(database.connectionString);
    await applySchema(database.connectionString, database.provisioning);
  } catch (error) {
    await database.shutdown();
    throw error;
  }

  project.provide('databaseUrl', database.connectionString);
  project.provide('databaseProvisioning', database.provisioning);

  return async () => {
    await database.shutdown();
  };
}

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
    databaseProvisioning: 'provided' | 'embedded';
  }
}
