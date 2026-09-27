import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createTestApi, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { MIGRATIONS_DIR, createPool } from '../helpers/database.ts';
import {
  createCustomer,
  createEmployee,
  createLead,
  createSite,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * Migration 20260927400000: "אשדןד" is "אשדוד" (release-gates round,
 * 2026-09-27).
 *
 * Staging's "נטו סירחון אשדוד" holds service_area 'אשדןד'. Areas are read from
 * the records, so the dropdown offered the typo as an area of its own. The
 * migration corrects exactly that value on sites and leads, and is a no-op
 * wherever it is absent — Production, a fresh database, a second run.
 */

const MIGRATION = path.join(MIGRATIONS_DIR, '20260927400000_staging_ashdod_service_area.sql');

let pool: Pool;
let api: TestApi;
let migrationSql: string;
let office: { employeeId: string; authUserId: string };

beforeAll(async () => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
  migrationSql = await readFile(MIGRATION, 'utf8');
});

afterAll(async () => {
  await truncateAll(pool);
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
  office = await createEmployee(pool, 'office_staff');
});

async function siteIn(area: string | null, name: string): Promise<string> {
  const id = await createSite(pool, await createCustomer(pool, name), name);
  await pool.query(`update public.sites set service_area = $2 where id = $1`, [id, area]);
  return id;
}

async function areaOf(table: 'sites' | 'leads', id: string): Promise<string | null> {
  const { rows } = await pool.query<{ service_area: string | null }>(
    `select service_area from public.${table} where id = $1`,
    [id],
  );
  return rows[0]!.service_area;
}

const offered = async () =>
  expectData<{ items: { name: string }[] }>(
    await api.get('/service-areas', { as: office.authUserId }),
  ).items.map((item) => item.name);

describe('the Ashdod typo, as Staging holds it', () => {
  it('becomes "אשדוד" on the site and on a lead, and the dropdown offers one Ashdod', async () => {
    const typo = await siteIn('אשדןד', 'נטו סירחון אשדוד');
    const right = await siteIn('אשדוד', 'סניף אשדוד');
    const jerusalem = await siteIn('ירושלים', 'סניף ירושלים');
    const lead = await createLead(pool, office.employeeId);
    await pool.query(`update public.leads set service_area = ' אשדןד ' where id = $1`, [lead]);

    expect(await offered()).toEqual(['אשדוד', 'אשדןד', 'ירושלים']);

    await pool.query(migrationSql);

    expect(await areaOf('sites', typo)).toBe('אשדוד');
    expect(await areaOf('leads', lead)).toBe('אשדוד');
    expect(await areaOf('sites', right)).toBe('אשדוד');
    expect(await areaOf('sites', jerusalem)).toBe('ירושלים');
    expect(await offered()).toEqual(['אשדוד', 'ירושלים']);
  });

  it('is a no-op on a second run, and where the typo was never there', async () => {
    const typo = await siteIn('אשדןד', 'נטו סירחון אשדוד');
    const empty = await siteIn(null, 'בלי אזור');
    await pool.query(migrationSql);
    const { rows: before } = await pool.query<{ id: string; updated_at: Date }>(
      `select id, updated_at from public.sites order by id`,
    );

    await pool.query(migrationSql);

    const { rows: after } = await pool.query<{ id: string; updated_at: Date }>(
      `select id, updated_at from public.sites order by id`,
    );
    // Nothing matched, so nothing was written — not even updated_at moved.
    expect(after).toEqual(before);
    expect(await areaOf('sites', typo)).toBe('אשדוד');
    expect(await areaOf('sites', empty)).toBeNull();
  });

  it('runs on an empty database without touching anything', async () => {
    await expect(pool.query(migrationSql)).resolves.toBeDefined();
    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.sites`,
    );
    expect(rows[0]!.count).toBe('0');
  });
});
