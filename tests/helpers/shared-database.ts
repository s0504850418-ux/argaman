import { applySchema, provisionDatabase, resetSchema } from './database.ts';
import type { DatabaseProvisioning, ProvisionedDatabase } from './database.ts';

/**
 * One database, shared by every Vitest project that needs it.
 *
 * The integration and permissions projects both declare the same global setup,
 * and Vitest runs each project's setup in the same process. Provisioning
 * independently would mean two embedded PostgreSQL servers racing for one
 * port, and the loser takes the whole run down with it. Reference counting
 * means the schema is built once and torn down when the last project is done.
 */

interface SharedHandle {
  connectionString: string;
  provisioning: DatabaseProvisioning;
}

let pending: Promise<ProvisionedDatabase> | null = null;
let holders = 0;

export async function acquireDatabase(): Promise<SharedHandle> {
  holders += 1;

  pending ??= (async () => {
    const database = await provisionDatabase();
    try {
      await resetSchema(database.connectionString);
      await applySchema(database.connectionString, database.provisioning);
    } catch (error) {
      await database.shutdown();
      pending = null;
      throw error;
    }
    return database;
  })();

  try {
    const database = await pending;
    return {
      connectionString: database.connectionString,
      provisioning: database.provisioning,
    };
  } catch (error) {
    holders -= 1;
    throw error;
  }
}

export async function releaseDatabase(): Promise<void> {
  holders -= 1;
  if (holders > 0 || pending === null) return;

  const database = await pending;
  pending = null;
  await database.shutdown();
}
