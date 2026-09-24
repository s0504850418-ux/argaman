import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { REPO_ROOT, createPool } from '../helpers/database.ts';
import {
  createCustomer,
  createCustomerUser,
  createEmployee,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * The maintenance catalog (DECISIONS.md §36), stage 1.
 *
 * The owner approved one matrix row: every member of staff reads the catalog,
 * management alone edits it. These cases hold the route to exactly that, and
 * the migration's data to the list the owner wrote.
 */

interface Item {
  id: string;
  tier_id: string;
  name: string;
  limit_note: string | null;
  is_active: boolean;
}

interface Tier {
  id: string;
  code: string;
  max_items: number | null;
  max_repairs_per_item: number | null;
  quota_hours: string;
  is_active: boolean;
  items: Item[];
}

interface Catalog {
  tiers: Tier[];
  surcharges: { id: string; name: string; amount: string; is_active: boolean }[];
  sos_reasons: { id: string; name: string; is_active: boolean }[];
}

const MIGRATION = path.join(
  REPO_ROOT,
  'supabase',
  'migrations',
  '20260925100400_maintenance_catalog.sql',
);
const TIER_A = '62000000-0000-4000-8000-000000000001';
const TIER_C = '62000000-0000-4000-8000-000000000003';

let pool: Pool;
let api: TestApi;
let catalogData: string;

let owner: { employeeId: string; authUserId: string };
let office: { employeeId: string; authUserId: string };
let senior: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };

beforeAll(async () => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
  // The tables are created once by the migration; the suite truncates them
  // between cases, so the data half is replayed on its own.
  const sql = await readFile(MIGRATION, 'utf8');
  catalogData = sql.slice(sql.indexOf('insert into public.maintenance_rate_tiers'));
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
  await pool.query(catalogData);

  owner = await createEmployee(pool, 'owner_admin');
  office = await createEmployee(pool, 'office_staff');
  senior = await createEmployee(pool, 'senior_technician');
  technician = await createEmployee(pool, 'technician');
  const customerId = await createCustomer(pool, 'Bakery');
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
});

async function catalogAs(authUserId: string): Promise<Catalog> {
  return expectData<Catalog>(await api.get('/maintenance-catalog', { as: authUserId }));
}

describe('the list the owner wrote', () => {
  it('has three tiers, each worth one hour, with their limits', async () => {
    const { tiers } = await catalogAs(owner.authUserId);

    expect(
      tiers.map((tier) => [
        tier.code,
        tier.max_items,
        tier.max_repairs_per_item,
        tier.quota_hours,
        tier.items.length,
      ]),
    ).toEqual([
      ['א', 5, 3, '1.00', 13],
      ['ב', 2, 2, '1.00', 17],
      ['ג', 1, null, '1.00', 22],
    ]);
  });

  it('keeps the limits written next to an item', async () => {
    const { tiers } = await catalogAs(owner.authUserId);
    const tierC = tiers.find((tier) => tier.code === 'ג')!;
    const note = (name: string) => tierC.items.find((item) => item.name === name)?.limit_note;

    expect(note('טיפול גינה')).toBe('עד 2 מ"ר');
    expect(note('ריתוך')).toBe('עד 6 עבודות');
    expect(note('טיפול יסודי מזגן')).toBe('גז ושטיפה');
    expect(note('החלפת אסלה')).toBeNull();
  });

  it('lists the pipe surcharge at 400 before VAT, and the five SOS reasons', async () => {
    const { surcharges, sos_reasons } = await catalogAs(owner.authUserId);

    expect(surcharges.map((row) => [row.name, row.amount])).toEqual([
      ['פתיחת סתימת צנרת', '400.00'],
    ]);
    expect(sos_reasons.map((row) => row.name)).toEqual([
      'הפסקת חשמל',
      'תקלת מיזוג',
      'הפסקת קירור',
      'בית/חדר נעול',
      'הצפת מים/ביוב',
    ]);
  });
});

describe('who reads it', () => {
  it('is read by every member of staff, the technician included', async () => {
    for (const as of [owner, office, senior, technician]) {
      const { tiers } = await catalogAs(as.authUserId);
      expect(tiers).toHaveLength(3);
    }
  });

  it('is closed to a customer', async () => {
    const response = await api.get('/maintenance-catalog', { as: accountOwner.authUserId });
    expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
  });

  it('shows retired rows to management only', async () => {
    const { tiers } = await catalogAs(owner.authUserId);
    const item = tiers[0]!.items[0]!;
    await api.patch(
      `/maintenance-catalog/items/${item.id}`,
      { is_active: false },
      { as: owner.authUserId },
    );

    const forOwner = (await catalogAs(owner.authUserId)).tiers[0]!.items;
    const forTechnician = (await catalogAs(technician.authUserId)).tiers[0]!.items;
    expect(forOwner.find((row) => row.id === item.id)?.is_active).toBe(false);
    expect(forTechnician.find((row) => row.id === item.id)).toBeUndefined();
  });
});

describe('who edits it', () => {
  it('is edited by management alone', async () => {
    for (const as of [office, senior, technician]) {
      const create = await api.post(
        '/maintenance-catalog/items',
        { tier_id: TIER_A, name: 'פריט ניסיון' },
        { as: as.authUserId },
      );
      expect(errorCode(create)).toBe('ROLE_NOT_PERMITTED');

      const update = await api.patch(
        `/maintenance-catalog/tiers/${TIER_A}`,
        { max_items: 6 },
        { as: as.authUserId },
      );
      expect(errorCode(update)).toBe('ROLE_NOT_PERMITTED');
    }

    const { rows } = await pool.query<{ count: number }>(
      `select count(*)::int as count from public.maintenance_catalog_items where name = 'פריט ניסיון'`,
    );
    expect(rows[0]!.count).toBe(0);
  });

  it('lets management add an item, and writes it to the log', async () => {
    const created = expectData<Item>(
      await api.post(
        '/maintenance-catalog/items',
        { tier_id: TIER_C, name: 'החלפת דוד', limit_note: 'עד 50 ליטר' },
        { as: owner.authUserId },
      ),
    );

    expect(created).toMatchObject({ tier_id: TIER_C, limit_note: 'עד 50 ליטר', is_active: true });
    const { rows } = await pool.query<{ action: string; entity_type: string }>(
      `select action, entity_type from public.audit_log where entity_id = $1`,
      [created.id],
    );
    expect(rows).toEqual([
      { action: 'maintenance_catalog.created', entity_type: 'maintenance_catalog_items' },
    ]);
  });

  it('refuses a second item with the same name', async () => {
    const response = await api.post(
      '/maintenance-catalog/items',
      { tier_id: TIER_A, name: ' תיקון ברז ' },
      { as: owner.authUserId },
    );
    expect(errorCode(response)).toBe('CONFLICT');
  });

  it('changes a tier limit, clears one, and logs both sides', async () => {
    const updated = expectData<Tier>(
      await api.patch(
        `/maintenance-catalog/tiers/${TIER_A}`,
        { max_items: 6, max_repairs_per_item: null },
        { as: owner.authUserId },
      ),
    );
    expect(updated).toMatchObject({ max_items: 6, max_repairs_per_item: null });

    const { rows } = await pool.query<{
      previous: { max_items: number };
      next: { max_items: number };
    }>(
      `select previous_value as previous, new_value as next from public.audit_log
        where entity_id = $1 and action = 'maintenance_catalog.updated'`,
      [TIER_A],
    );
    expect(rows[0]!.previous.max_items).toBe(5);
    expect(rows[0]!.next.max_items).toBe(6);
  });

  it('adds a surcharge and an SOS reason', async () => {
    const surcharge = await api.post(
      '/maintenance-catalog/surcharges',
      { name: 'עבודת לילה', amount: '250' },
      { as: owner.authUserId },
    );
    expect(expectData<{ amount: string }>(surcharge).amount).toBe('250.00');

    const reason = await api.post(
      '/maintenance-catalog/sos-reasons',
      { name: 'נזילת גז' },
      { as: owner.authUserId },
    );
    expect(expectData<{ name: string }>(reason).name).toBe('נזילת גז');
  });

  it('refuses a surcharge of nothing', async () => {
    const response = await api.post(
      '/maintenance-catalog/surcharges',
      { name: 'ריקה', amount: '0' },
      { as: owner.authUserId },
    );
    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });
});
