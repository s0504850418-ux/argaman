import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import { createEmployee, truncateAll } from '../helpers/factories.ts';

/**
 * Employee salaries (owner approval 2026-10-01, finding 19): the owner's
 * own record of what each employee costs a month. Append-only history,
 * server-computed totals, owner-only on every path — and deliberately not
 * connected to anything: recording a salary creates no expense and touches
 * no charge. The role-by-role API lockout is in api-route-matrix; the
 * data-layer lockout in rls-read-access; here the business behaviour.
 */

interface SalaryRecord {
  id: string;
  monthly_salary: string;
  car_provided: boolean;
  car_monthly_cost: string | null;
  benefits: { description: string; amount: string }[];
  effective_from: string;
  total_monthly_cost: string;
}

interface SalaryList {
  items: { employee_id: string; full_name: string; role: string; salary: SalaryRecord | null }[];
  monthly_total: string;
}

let pool: Pool;
let api: TestApi;
let owner: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let office: { employeeId: string; authUserId: string };

const record = (body: Record<string, unknown>) =>
  api.post('/salaries', body, { as: owner.authUserId });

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
  technician = await createEmployee(pool, 'technician');
  office = await createEmployee(pool, 'office_staff');
});

describe('recording and listing', () => {
  it('lists every active employee, says "not yet entered" with null, and totals what the server computed', async () => {
    const created = expectData<SalaryRecord>(
      await record({
        employee_id: technician.employeeId,
        monthly_salary: '9000.00',
        car_provided: true,
        car_monthly_cost: '1500.00',
        benefits: [
          { description: 'טלפון', amount: '150.00' },
          { description: 'ארוחות', amount: '350.00' },
        ],
        effective_from: '2026-10-01',
      }),
    );
    expect(created.total_monthly_cost).toBe('11000.00');

    const list = expectData<SalaryList>(await api.get('/salaries', { as: owner.authUserId }));
    const technicianRow = list.items.find((item) => item.employee_id === technician.employeeId);
    expect(technicianRow?.salary).toMatchObject({
      monthly_salary: '9000.00',
      car_monthly_cost: '1500.00',
      total_monthly_cost: '11000.00',
    });
    expect(technicianRow?.salary?.benefits).toHaveLength(2);
    expect(technicianRow?.role).toBe('technician');

    // The owner and the office are listed too, not yet entered.
    const officeRow = list.items.find((item) => item.employee_id === office.employeeId);
    expect(officeRow?.salary).toBeNull();

    // The headline total is the records in force, server-added.
    expect(list.monthly_total).toBe('11000.00');
  });

  it('a change is a new record: the history keeps both, the list shows the one in force', async () => {
    await record({
      employee_id: technician.employeeId,
      monthly_salary: '9000.00',
      car_provided: false,
      effective_from: '2026-06-01',
    });
    await record({
      employee_id: technician.employeeId,
      monthly_salary: '9800.00',
      car_provided: false,
      effective_from: '2026-10-01',
    });

    const history = expectData<{ records: SalaryRecord[] }>(
      await api.get(`/salaries/${technician.employeeId}`, { as: owner.authUserId }),
    );
    expect(history.records.map((entry) => entry.monthly_salary)).toEqual(['9800.00', '9000.00']);

    const list = expectData<SalaryList>(await api.get('/salaries', { as: owner.authUserId }));
    expect(
      list.items.find((item) => item.employee_id === technician.employeeId)?.salary?.monthly_salary,
    ).toBe('9800.00');

    // And the database refuses a rewrite outright.
    await expect(
      pool.query(`update public.employee_salaries set monthly_salary = 1 where true`),
    ).rejects.toThrow(/append-only/);
  });

  it('refuses a car cost without a car, in words', async () => {
    const refused = await record({
      employee_id: technician.employeeId,
      monthly_salary: '9000.00',
      car_provided: false,
      car_monthly_cost: '1200.00',
      effective_from: '2026-10-01',
    });
    expect(errorCode(refused)).toBe('VALIDATION_FAILED');
  });
});

describe('what it never touches, and who it never shows', () => {
  it('creates no expense and no charge', async () => {
    await record({
      employee_id: technician.employeeId,
      monthly_salary: '9000.00',
      car_provided: false,
      effective_from: '2026-10-01',
    });
    const counts = await pool.query<{ expenses: string; charges: string }>(
      `select (select count(*)::text from public.expenses) as expenses,
              (select count(*)::text from public.charges) as charges`,
    );
    expect(counts.rows[0]).toEqual({ expenses: '0', charges: '0' });
  });

  it('audits who and when — never the amounts', async () => {
    await record({
      employee_id: technician.employeeId,
      monthly_salary: '9000.00',
      car_provided: false,
      benefits: [{ description: 'טלפון', amount: '150.00' }],
      effective_from: '2026-10-01',
    });
    const audit = await pool.query<{ new_value: Record<string, unknown> }>(
      `select new_value from public.audit_log where action = 'salary.recorded'`,
    );
    expect(audit.rows).toHaveLength(1);
    const entry = audit.rows[0]!.new_value;
    expect(entry['employee_id']).toBe(technician.employeeId);
    expect(JSON.stringify(entry)).not.toContain('9000');
    expect(JSON.stringify(entry)).not.toContain('150');
  });

  it('an employee cannot read even their own salary', async () => {
    await record({
      employee_id: technician.employeeId,
      monthly_salary: '9000.00',
      car_provided: false,
      effective_from: '2026-10-01',
    });
    expect(errorCode(await api.get('/salaries', { as: technician.authUserId }))).toBe(
      'ROLE_NOT_PERMITTED',
    );
    expect(
      errorCode(await api.get(`/salaries/${technician.employeeId}`, { as: technician.authUserId })),
    ).toBe('ROLE_NOT_PERMITTED');
  });
});
