import { Client } from 'pg';

import { applySchema, provisionDatabase } from './database.ts';
import type { DatabaseProvisioning, ProvisionedDatabase } from './database.ts';

/**
 * One PostgreSQL server, one database per Vitest project.
 *
 * Vitest runs projects concurrently, and the suites are not read-only: the
 * integration tests truncate between cases while the permission suite is
 * reading its fixture. Sharing a database means one suite wipes the other's
 * world halfway through, which surfaces as a wrong-looking authorization
 * failure rather than as the plumbing problem it is.
 *
 * So the server is shared — starting a second PostgreSQL per project would be
 * slow — and each project gets its own database on it, created and migrated
 * independently. The server is reference-counted and shut down when the last
 * project finishes.
 */

interface SharedHandle {
  connectionString: string;
  provisioning: DatabaseProvisioning;
}

let server: Promise<ProvisionedDatabase> | null = null;
let holders = 0;

function databaseNameFor(project: string): string {
  const sanitised = project.replace(/[^a-z0-9_]/gi, '_').toLowerCase();
  return `argaman_test_${sanitised}`;
}

function withDatabase(connectionString: string, databaseName: string): string {
  const url = new URL(connectionString);
  url.pathname = `/${databaseName}`;
  return url.toString();
}

async function createFreshDatabase(
  adminConnectionString: string,
  databaseName: string,
): Promise<void> {
  const admin = new Client({ connectionString: adminConnectionString });
  await admin.connect();
  try {
    // Dropping first means a run always starts from nothing, so a migration
    // that only works against an already-migrated database fails here.
    await admin.query(`drop database if exists ${databaseName} with (force)`);
    await admin.query(`create database ${databaseName}`);
  } finally {
    await admin.end();
  }
}

export async function acquireDatabase(project: string): Promise<SharedHandle> {
  holders += 1;
  server ??= provisionDatabase();

  let provisioned: ProvisionedDatabase;
  try {
    provisioned = await server;
  } catch (error) {
    holders -= 1;
    server = null;
    throw error;
  }

  const databaseName = databaseNameFor(project);
  const connectionString = withDatabase(provisioned.connectionString, databaseName);

  try {
    await createFreshDatabase(provisioned.connectionString, databaseName);
    await applySchema(connectionString, provisioned.provisioning);
  } catch (error) {
    await releaseDatabase();
    throw error;
  }

  return { connectionString, provisioning: provisioned.provisioning };
}

export async function releaseDatabase(): Promise<void> {
  holders -= 1;
  if (holders > 0 || server === null) return;

  const provisioned = await server;
  server = null;
  await provisioned.shutdown();
}
