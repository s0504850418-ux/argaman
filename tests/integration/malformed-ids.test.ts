import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createTestApi, errorCode } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import { createEmployee, truncateAll } from '../helpers/factories.ts';

/**
 * A path that names no record is "not found", never a server error.
 *
 * Found on the simulated work day (2026-09-25): every route answered a
 * malformed id — `/visits/undefined`, `/overages/1` — with 500, because the
 * text reached a uuid column and Postgres refused the cast. A real failure and
 * a mistyped link looked the same.
 */

let pool: Pool;
let api: TestApi;
let owner: { employeeId: string; authUserId: string };

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
  owner = await createEmployee(pool, 'owner_admin');
});

describe('a malformed id in the path', () => {
  it.each([
    '/visits/undefined',
    '/tickets/abc',
    '/sos/xyz',
    '/sites/not-a-uuid',
    '/overages/1',
    '/expenses/import/zzz',
    `/sites/${randomUUID()}/charges/nope`,
  ])('GET %s is not found', async (path) => {
    const response = await api.get(path, { as: owner.authUserId });
    expect(response.status).toBe(404);
    expect(errorCode(response)).toBe('NOT_FOUND');
  });

  it('is refused on a write too, before anything runs', async () => {
    const response = await api.post(
      '/visits/undefined/cancel',
      { reason: 'x' },
      { as: owner.authUserId },
    );
    expect(response.status).toBe(404);
  });

  it('leaves a well-formed id that names nothing to the route', async () => {
    const response = await api.get(`/visits/${randomUUID()}`, { as: owner.authUserId });
    expect(response.status).toBe(404);
  });
});
