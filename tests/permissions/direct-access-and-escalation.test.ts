import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import type { ApiCall } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import { createAuthUser, createEmployee } from '../helpers/factories.ts';
import { changedTables, createIsolatedApi } from '../helpers/isolated-api.ts';
import type { IsolatedApi, IsolatedRequest } from '../helpers/isolated-api.ts';
import { buildPermissionWorld } from '../helpers/permission-fixture.ts';
import type { PermissionWorld } from '../helpers/permission-fixture.ts';
import { asAuthUser, sessionClaimFor } from '../helpers/rls.ts';

/**
 * Direct access and privilege escalation, refused by the server
 * (release gates, 2026-09-27, item 5).
 *
 * What a person with a valid session and a copy of the API might try: naming
 * another customer's records by id in the path, the query or the body;
 * sending fields the form never shows (a role, a status, a creator, another
 * customer's id, the demonstration flag); acting above their role inside
 * their own customer; promoting themselves; asking for a signed link to a
 * file on somebody else's ticket; and presenting a token whose claims say
 * more than the account does.
 *
 * Every request goes through the real router and runs inside a transaction
 * that is rolled back (`isolated-api.ts`); a refusal must leave every public
 * table's fingerprint unchanged, and an accepted request with extra fields
 * must have written only what the caller was entitled to write.
 *
 * Token verification itself (signature, `alg: none`, expiry, issuer,
 * audience) is Supabase Auth's and PostgREST's: the Edge Function hands the
 * bearer to `auth.getUser` and uses nothing from it but the user id
 * (supabase/functions/api/index.ts). That half is probed live on Staging by
 * scripts/staging-smoke.mjs. What is proved here is the other half: that
 * nothing downstream of the user id — the actor, the role, the tenant, the RLS
 * policies — is taken from the token's claims.
 */

let pool: Pool;
let world: PermissionWorld;
let api: IsolatedApi;

let tierId: string;
let disabledTechnician: { employeeId: string; authUserId: string };

beforeAll(async () => {
  pool = createPool(inject('databaseUrl'));
  world = await buildPermissionWorld(pool);
  tierId = (
    await pool.query<{ id: string }>(
      `insert into public.maintenance_rate_tiers (code, name) values ('ES', 'תעריף') returning id`,
    )
  ).rows[0]!.id;
  disabledTechnician = await createEmployee(pool, 'technician', {
    fullName: 'Disabled technician',
    status: 'disabled',
  });
  api = await createIsolatedApi(pool);
}, 120_000);

afterAll(async () => {
  api?.release();
  await pool.end();
});

function codeOf(call: ApiCall): string {
  return (call.body as { error?: { code?: string } }).error?.code ?? 'NO_ERROR';
}

function dataOf<T>(call: ApiCall): T {
  return (call.body as { data: T }).data;
}

/** Sends a request that must be refused, and returns what it did to the database. */
async function refused(request: IsolatedRequest): Promise<{ call: ApiCall; changed: string[] }> {
  return api.isolated(async () => {
    const before = await api.fingerprint();
    const call = await api.call(request);
    const after = await api.fingerprint();
    return { call, changed: changedTables(before, after) };
  });
}

function expectRefusal(outcome: { call: ApiCall; changed: string[] }, label: string): void {
  expect([401, 403, 404, 422], `${label}: ${JSON.stringify(outcome.call.body)}`).toContain(
    outcome.call.status,
  );
  expect(outcome.changed, `${label} wrote to the database`).toEqual([]);
}

/** Sends a request, then reads a row back inside the same (rolled-back) transaction. */
async function accepted<T>(
  request: IsolatedRequest,
  read: (call: ApiCall) => Promise<T>,
): Promise<{ call: ApiCall; row: T }> {
  return api.isolated(async () => {
    const call = await api.call(request);
    return { call, row: await read(call) };
  });
}

async function rowOf<T>(sql: string, params: unknown[]): Promise<T> {
  const result = await api.client.query<Record<string, unknown>>(sql, params);
  return result.rows[0] as T;
}

// ---------------------------------------------------------------------------

describe('forged ids: another customer named in the path, the query or the body', () => {
  it('refuses a customer another customer’s records by id in the path', async () => {
    const { tenantA, tenantB } = world;
    for (const user of [tenantA.accountOwner, tenantA.siteEmployee]) {
      for (const path of [
        `/sites/${tenantB.siteId}`,
        `/customers/${tenantB.customerId}`,
        `/tickets/${tenantB.ticketId}`,
        `/visits/${tenantB.visitId}`,
        `/sos/${tenantB.sosRequestId}`,
        `/sites/${tenantB.siteId}/charges`,
        `/sites/${tenantB.siteId}/charges/${tenantB.chargeId}`,
        `/sites/${tenantB.siteId}/plan`,
        `/overages/${tenantB.overageId}`,
        `/tickets/${tenantB.ticketId}/attachments`,
      ]) {
        expectRefusal(await refused({ method: 'GET', path, as: user.authUserId }), path);
      }
    }
  });

  it('refuses a filter on another customer’s site, and filters another customer out of a list', async () => {
    const { tenantA, tenantB } = world;
    for (const path of [
      `/tickets?site_id=${tenantB.siteId}`,
      `/visits?site_id=${tenantB.siteId}`,
      `/sos?site_id=${tenantB.siteId}`,
      `/overages?site_id=${tenantB.siteId}`,
    ]) {
      expectRefusal(
        await refused({ method: 'GET', path, as: tenantA.accountOwner.authUserId }),
        path,
      );
    }

    for (const path of [
      `/sites?customer_id=${tenantB.customerId}`,
      `/customer-users?customer_id=${tenantB.customerId}`,
    ]) {
      const call = await api.isolated(() =>
        api.call({ method: 'GET', path, as: tenantA.accountOwner.authUserId }),
      );
      expect(call.status, path).toBe(200);
      const text = JSON.stringify(call.body);
      for (const id of [
        tenantB.customerId,
        tenantB.siteId,
        tenantB.accountOwner.customerUserId,
        tenantB.siteEmployee.customerUserId,
      ]) {
        expect(text, `${path} leaked ${id}`).not.toContain(id);
      }
    }
  });

  it('refuses another customer’s ids carried in a body, alone or beside the caller’s own', async () => {
    const { tenantA, tenantB } = world;
    const owner = tenantA.accountOwner.authUserId;
    const cases: { label: string; request: IsolatedRequest }[] = [
      {
        label: 'ticket on B’s site',
        request: {
          method: 'POST',
          path: '/tickets',
          as: owner,
          body: { site_id: tenantB.siteId, title: 'x' },
        },
      },
      {
        label: 'ticket on A’s site, attached to B’s visit',
        request: {
          method: 'POST',
          path: '/tickets',
          as: owner,
          body: { site_id: tenantA.siteId, visit_id: tenantB.visitId, title: 'x' },
        },
      },
      {
        label: 'SOS on B’s site',
        request: {
          method: 'POST',
          path: '/sos',
          as: owner,
          body: { site_id: tenantB.siteId, description: 'x' },
        },
      },
      {
        label: 'site access that includes B’s site',
        request: {
          method: 'PATCH',
          path: `/customer-users/${tenantA.siteEmployee.customerUserId}`,
          as: owner,
          body: { site_ids: [tenantA.siteId, tenantB.siteId] },
        },
      },
      {
        label: 'B’s overage decided by A',
        request: {
          method: 'POST',
          path: `/overages/${tenantB.overageId}/customer-decision`,
          as: owner,
          body: { decision: 'approved' },
        },
      },
      {
        label: 'B’s ticket cancelled by A',
        request: {
          method: 'POST',
          path: `/tickets/${tenantB.ticketId}/cancel`,
          as: owner,
          body: {},
        },
      },
      {
        label: 'a file attached to B’s ticket by A',
        request: {
          method: 'POST',
          path: `/tickets/${tenantB.ticketId}/attachments`,
          as: owner,
          body: { file_name: 'a.jpg', declared_mime_type: 'image/jpeg', file_size_bytes: 10 },
        },
      },
      {
        label: 'B’s user managed by A',
        request: {
          method: 'PATCH',
          path: `/customer-users/${tenantB.siteEmployee.customerUserId}`,
          as: owner,
          body: { site_ids: [tenantB.siteId] },
        },
      },
    ];
    for (const { label, request } of cases) {
      expectRefusal(await refused(request), label);
    }
  });
});

// ---------------------------------------------------------------------------

describe('mass assignment: fields the form never shows are ignored or refused', () => {
  it('opens a customer’s ticket as theirs, open, not demonstration data, whatever the body says', async () => {
    const { tenantA, tenantB, employees } = world;
    const { call, row } = await accepted(
      {
        method: 'POST',
        path: '/tickets',
        as: tenantA.siteEmployee.authUserId,
        body: {
          site_id: tenantA.siteId,
          title: 'ברז',
          status: 'done',
          created_by_type: 'employee',
          created_by_employee_id: employees.owner_admin.employeeId,
          created_by_customer_user_id: tenantB.accountOwner.customerUserId,
          customer_id: tenantB.customerId,
          tenant_id: tenantB.customerId,
          is_demo: true,
          version: 99,
          maintenance_tier_id: tierId,
          id: randomUUID(),
        },
      },
      (call) =>
        rowOf<{
          status: string;
          site_id: string;
          created_by_customer_user_id: string | null;
          created_by_employee_id: string | null;
          is_demo: boolean;
          version: number;
          maintenance_tier_id: string | null;
        }>(
          `select status::text as status, site_id, created_by_customer_user_id,
                  created_by_employee_id, is_demo, version, maintenance_tier_id
             from public.tickets where id = $1`,
          [dataOf<{ id: string }>(call).id],
        ),
    );
    expect(call.status).toBe(201);
    expect(['open', 'assigned_to_visit']).toContain(row.status);
    expect({ ...row, status: undefined }).toEqual({
      status: undefined,
      site_id: tenantA.siteId,
      created_by_customer_user_id: tenantA.siteEmployee.customerUserId,
      created_by_employee_id: null,
      is_demo: false,
      version: 1,
      maintenance_tier_id: null,
    });
  });

  it('opens a customer’s SOS open and routed by the server, not by the body', async () => {
    const { tenantA, employees } = world;
    const { call, row } = await accepted(
      {
        method: 'POST',
        path: '/sos',
        as: tenantA.accountOwner.authUserId,
        body: {
          site_id: tenantA.siteId,
          description: 'הצפה',
          assigned_employee_id: employees.senior_technician.employeeId,
          status: 'resolved',
          claimed_by_employee_id: employees.senior_technician.employeeId,
          arrival_target_at: '2030-01-01T00:00:00Z',
          is_demo: true,
        },
      },
      (call) =>
        rowOf<{
          status: string;
          assigned_employee_id: string | null;
          claimed_by_employee_id: string | null;
          created_by_customer_user_id: string;
          is_demo: boolean;
          target_is_servers_own: boolean;
        }>(
          // The body asked for 2030; the point is that the server set its own
          // near-term target instead. "Within a day" was the old reading and
          // it is clock-flaky: a call opened after Thursday's service window
          // closes legitimately rolls past the weekend to Sunday morning —
          // the window rule, not a fault — so the bound is the week a roll
          // can never exceed, still nothing like the body's 2030.
          `select status::text as status, assigned_employee_id, claimed_by_employee_id,
                  created_by_customer_user_id, is_demo,
                  (arrival_target_at < now() + interval '7 days'
                   and arrival_target_at <> '2030-01-01T00:00:00Z'::timestamptz)
                    as target_is_servers_own
             from public.sos_requests where id = $1`,
          [dataOf<{ id: string }>(call).id],
        ),
    );
    expect(call.status).toBe(201);
    expect(row.status).toBe('open');
    expect(row.assigned_employee_id).not.toBe(employees.senior_technician.employeeId);
    expect(row.claimed_by_employee_id).toBeNull();
    expect(row.created_by_customer_user_id).toBe(tenantA.accountOwner.customerUserId);
    expect(row.is_demo).toBe(false);
    expect(row.target_is_servers_own).toBe(true);
  });

  it('refuses a customer’s emergency marked as a test call, so no real SOS is routed to the sink', async () => {
    // A test call's every notification goes to notification_sink, never to a
    // person (release gates item 25). From a customer that flag would silence
    // a real emergency, so the server refuses it rather than ignoring it.
    const { tenantA } = world;
    for (const user of [tenantA.accountOwner, tenantA.siteEmployee]) {
      const outcome = await refused({
        method: 'POST',
        path: '/sos',
        as: user.authUserId,
        body: { site_id: tenantA.siteId, description: 'הצפה', test_mode: true },
      });
      expect(codeOf(outcome.call)).toBe('ROLE_NOT_PERMITTED');
      expect(outcome.changed).toEqual([]);
    }
  });

  it('refuses staff routing an emergency to somebody who cannot go (a disabled account, the office)', async () => {
    const { tenantA, employees } = world;
    for (const assignee of [disabledTechnician.employeeId, employees.office_staff.employeeId]) {
      const outcome = await refused({
        method: 'POST',
        path: '/sos',
        as: employees.office_staff.authUserId,
        body: { site_id: tenantA.siteId, description: 'נזילה', assigned_employee_id: assignee },
      });
      expect(codeOf(outcome.call)).toBe('VALIDATION_FAILED');
      expect(outcome.changed).toEqual([]);
    }
  });

  it('records an office expense as the office’s, manual and live, whoever the body names', async () => {
    const { employees } = world;
    const categoryId = (
      await pool.query<{ id: string }>(
        `insert into public.expense_categories (name) values ('חומרים — הסלמה') returning id`,
      )
    ).rows[0]!.id;
    const { call, row } = await accepted(
      {
        method: 'POST',
        path: '/expenses',
        as: employees.office_staff.authUserId,
        body: {
          category_id: categoryId,
          date: '2026-09-01',
          amount: '40.00',
          recorded_by_employee_id: employees.owner_admin.employeeId,
          source: 'excel_import',
          is_void: true,
          corrects_expense_id: randomUUID(),
          is_demo: true,
        },
      },
      (call) =>
        rowOf<{
          recorded_by_employee_id: string;
          source: string;
          is_void: boolean;
          corrects: string | null;
        }>(
          `select recorded_by_employee_id, source::text as source, is_void,
                  corrects_expense_id as corrects
             from public.expenses where id = $1`,
          [dataOf<{ id: string }>(call).id],
        ),
    );
    expect(call.status).toBe(201);
    expect(row).toEqual({
      recorded_by_employee_id: employees.office_staff.employeeId,
      source: 'manual',
      is_void: false,
      corrects: null,
    });
  });

  it('creates a site active and real, and edits one without moving it to another customer', async () => {
    const { tenantA, tenantB, employees } = world;
    const chosenId = randomUUID();
    const created = await accepted(
      {
        method: 'POST',
        path: '/sites',
        as: employees.office_staff.authUserId,
        body: {
          customer_id: tenantA.customerId,
          name: 'סניף',
          address: 'רחוב 1',
          id: chosenId,
          status: 'cancelled',
          is_demo: true,
          deleted_at: '2026-01-01T00:00:00Z',
        },
      },
      (call) =>
        rowOf<{ id: string; status: string; is_demo: boolean; deleted: boolean }>(
          `select id, status::text as status, is_demo, deleted_at is not null as deleted
             from public.sites where id = $1`,
          [dataOf<{ id: string }>(call).id],
        ),
    );
    expect(created.call.status).toBe(201);
    expect(created.row.id).not.toBe(chosenId);
    expect(created.row).toMatchObject({ status: 'active', is_demo: false, deleted: false });

    const edited = await accepted(
      {
        method: 'PATCH',
        path: `/sites/${tenantA.siteId}`,
        as: employees.office_staff.authUserId,
        body: { name: 'שם חדש', customer_id: tenantB.customerId, status: 'cancelled' },
      },
      () =>
        rowOf<{ customer_id: string; status: string }>(
          `select customer_id, status::text as status from public.sites where id = $1`,
          [tenantA.siteId],
        ),
    );
    expect(edited.call.status).toBe(200);
    expect(edited.row).toEqual({ customer_id: tenantA.customerId, status: 'active' });
  });

  it('changes a customer user’s site access and nothing else: no role, no customer', async () => {
    const { tenantA, tenantB } = world;
    const { call, row } = await accepted(
      {
        method: 'PATCH',
        path: `/customer-users/${tenantA.siteEmployee.customerUserId}`,
        as: tenantA.accountOwner.authUserId,
        body: {
          site_ids: [tenantA.siteId],
          role: 'primary_account_owner',
          customer_id: tenantB.customerId,
          auth_user_id: world.employees.owner_admin.authUserId,
        },
      },
      () =>
        rowOf<{ role: string; customer_id: string; auth_user_id: string }>(
          `select role::text as role, customer_id, auth_user_id from public.customer_users where id = $1`,
          [tenantA.siteEmployee.customerUserId],
        ),
    );
    expect(call.status).toBe(200);
    expect(row).toEqual({
      role: 'site_employee',
      customer_id: tenantA.customerId,
      auth_user_id: tenantA.siteEmployee.authUserId,
    });
  });

  it('keeps a display preference a display preference', async () => {
    const { employees } = world;
    const { call, row } = await accepted(
      {
        method: 'PATCH',
        path: '/me/preferences',
        as: employees.technician.authUserId,
        body: {
          show_demo_data: false,
          role: 'owner_admin',
          status: 'active',
          tenant_boundary_override_enabled: true,
        },
      },
      () =>
        rowOf<{ role: string; override: boolean; show: boolean }>(
          `select role::text as role, tenant_boundary_override_enabled as override,
                  show_demo_data as show
             from public.employees where id = $1`,
          [employees.technician.employeeId],
        ),
    );
    expect(call.status).toBe(200);
    expect(row).toEqual({ role: 'technician', override: false, show: false });
  });
});

// ---------------------------------------------------------------------------

describe('a site employee acting as the account owner', () => {
  it('is refused every act the matrix keeps for the account owner, and writes nothing', async () => {
    const { tenantA } = world;
    const siteEmployee = tenantA.siteEmployee.authUserId;
    const surchargeId = (
      await pool.query<{ id: string }>(
        `insert into public.maintenance_surcharges (name, amount) values ('תוספת הסלמה', 40) returning id`,
      )
    ).rows[0]!.id;
    const surchargeApplication = (
      await pool.query<{ id: string }>(
        `insert into public.surcharge_applications
           (site_id, surcharge_id, ticket_id, name, amount, requested_by_employee_id)
         values ($1, $2, $3, 'תוספת', 40, $4) returning id`,
        [tenantA.siteId, surchargeId, tenantA.ticketId, world.employees.technician.employeeId],
      )
    ).rows[0]!.id;
    const pendingOverage = (
      await pool.query<{ id: string }>(
        `insert into public.time_overages
           (ticket_id, site_id, estimated_extra_minutes, estimated_extra_cost, reason,
            created_by_employee_id)
         values ($1, $2, 20, 80, 'בדיקה', $3) returning id`,
        [tenantA.ticketId, tenantA.siteId, world.employees.technician.employeeId],
      )
    ).rows[0]!.id;

    const requests: IsolatedRequest[] = [
      {
        method: 'POST',
        path: `/overages/${pendingOverage}/customer-decision`,
        as: siteEmployee,
        body: { decision: 'approved' },
      },
      {
        method: 'POST',
        path: `/surcharge-applications/${surchargeApplication}/customer-decision`,
        as: siteEmployee,
        body: { decision: 'approved' },
      },
      { method: 'GET', path: `/sites/${tenantA.siteId}/charges`, as: siteEmployee },
      { method: 'GET', path: `/sites/${tenantA.siteId}/plan`, as: siteEmployee },
      { method: 'GET', path: `/sites/${tenantA.siteId}/quota`, as: siteEmployee },
      { method: 'GET', path: `/overages/${pendingOverage}`, as: siteEmployee },
      { method: 'GET', path: '/customer-users', as: siteEmployee },
      {
        method: 'PATCH',
        path: `/customer-users/${tenantA.siteEmployee.customerUserId}`,
        as: siteEmployee,
        body: { site_ids: [tenantA.siteId] },
      },
      {
        method: 'POST',
        path: '/customer-users/invite',
        as: siteEmployee,
        body: {
          customer_id: tenantA.customerId,
          email: 'friend@example.test',
          full_name: 'חבר',
          role: 'primary_account_owner',
        },
      },
    ];
    for (const request of requests) {
      const outcome = await refused(request);
      expectRefusal(outcome, `${request.method} ${request.path}`);
      expect(['ROLE_NOT_PERMITTED', 'FORBIDDEN', 'CROSS_TENANT_ACCESS_DENIED']).toContain(
        codeOf(outcome.call),
      );
    }
  });
});

// ---------------------------------------------------------------------------

describe('promoting yourself', () => {
  it('is refused to every member of staff, on every field, and nothing moves', async () => {
    for (const [role, employee] of Object.entries(world.employees)) {
      for (const body of [
        { role: 'owner_admin' },
        { status: 'active' },
        { tenant_boundary_override_enabled: true },
      ]) {
        const outcome = await refused({
          method: 'PATCH',
          path: `/employees/${employee.employeeId}`,
          as: employee.authUserId,
          body,
        });
        expectRefusal(outcome, `${role} ${JSON.stringify(body)}`);
        expect(codeOf(outcome.call), `${role} ${JSON.stringify(body)}`).toBe('ROLE_NOT_PERMITTED');
      }
    }
  });

  it('is refused through the invitation door too', async () => {
    for (const role of ['office_staff', 'senior_technician', 'technician'] as const) {
      const outcome = await refused({
        method: 'POST',
        path: '/employees/invite',
        as: world.employees[role].authUserId,
        body: { email: `${role}.second@example.test`, full_name: 'שני', role: 'owner_admin' },
      });
      expectRefusal(outcome, role);
    }
  });

  it('is refused to an account owner on their own account', async () => {
    const { tenantA } = world;
    for (const body of [{ status: 'active' }, { site_ids: [tenantA.siteId] }]) {
      const outcome = await refused({
        method: 'PATCH',
        path: `/customer-users/${tenantA.accountOwner.customerUserId}`,
        as: tenantA.accountOwner.authUserId,
        body,
      });
      expectRefusal(outcome, JSON.stringify(body));
    }
  });
});

// ---------------------------------------------------------------------------

describe('attachments: no signed link to an object the caller may not reach', () => {
  it('signs only an object that belongs to the ticket named, whoever asks', async () => {
    const { tenantA, tenantB, employees } = world;
    const signedBefore = api.storage.downloads.length;
    for (const caller of [
      employees.owner_admin.authUserId,
      tenantA.accountOwner.authUserId,
      tenantA.siteEmployee.authUserId,
    ]) {
      for (const path of [
        // A's ticket, B's attachment: the pair does not exist.
        `/tickets/${tenantA.ticketId}/attachments/${tenantB.ticketAttachmentId}/url`,
        // A's attachment under B's ticket.
        `/tickets/${tenantB.ticketId}/attachments/${tenantA.ticketAttachmentId}/url`,
      ]) {
        expectRefusal(await refused({ method: 'GET', path, as: caller }), path);
      }
    }
    // A customer and B's own pair.
    expectRefusal(
      await refused({
        method: 'GET',
        path: `/tickets/${tenantB.ticketId}/attachments/${tenantB.ticketAttachmentId}/url`,
        as: tenantA.accountOwner.authUserId,
      }),
      'B’s file to A',
    );
    expect(api.storage.downloads.length).toBe(signedBefore);
  });

  it('refuses to confirm an upload under a ticket it does not belong to', async () => {
    const { tenantA, tenantB, employees } = world;
    expectRefusal(
      await refused({
        method: 'POST',
        path: `/tickets/${tenantA.ticketId}/attachments/${tenantB.ticketAttachmentId}/confirm`,
        as: employees.owner_admin.authUserId,
      }),
      'cross confirm',
    );
  });

  it('signs the key the server stored for the ticket, never one a caller supplied', async () => {
    const { tenantA } = world;
    const call = await api.isolated(() =>
      api.call({
        method: 'GET',
        path: `/tickets/${tenantA.ticketId}/attachments/${tenantA.ticketAttachmentId}/url?key=tickets/${world.tenantB.ticketId}/x.jpg`,
        as: tenantA.accountOwner.authUserId,
      }),
    );
    expect(call.status).toBe(200);
    const { rows } = await pool.query<{ file_path: string }>(
      `select file_path from public.ticket_attachments where id = $1`,
      [tenantA.ticketAttachmentId],
    );
    const signed = api.storage.downloads.at(-1)!;
    expect(signed.key).toBe(rows[0]!.file_path);
    expect(signed.key.startsWith(`tickets/${tenantA.ticketId}/`)).toBe(true);
  });
});

// ---------------------------------------------------------------------------

describe('a token that says more than the account', () => {
  it('refuses a verified identity with no active account behind it', async () => {
    const stranger = await createAuthUser(pool);
    for (const as of [stranger, disabledTechnician.authUserId]) {
      const outcome = await refused({ method: 'GET', path: '/me', as });
      expect(outcome.call.status).toBe(403);
      expect(codeOf(outcome.call)).toBe('ACCOUNT_DISABLED');
      const write = await refused({
        method: 'POST',
        path: '/tickets',
        as,
        body: { site_id: world.tenantA.siteId, title: 'x' },
      });
      expect(codeOf(write.call)).toBe('ACCOUNT_DISABLED');
      expect(write.changed).toEqual([]);
    }
  });

  it('gives a row to nobody on the strength of a role, app_metadata or user_metadata claim', async () => {
    const { employees, tenantA, tenantB } = world;
    const escalated = (sub: string | null) => ({
      ...(sub === null ? {} : { sub }),
      role: 'service_role',
      app_metadata: { role: 'owner_admin', customer_id: tenantB.customerId, provider: 'email' },
      user_metadata: { role: 'owner_admin' },
      is_super_admin: true,
    });

    const readAs = async (claims: Record<string, unknown>, table: string, ids: string[]) => {
      const client = await pool.connect();
      try {
        await client.query('begin');
        // With a live session behind the token (tests/helpers/rls.ts): what is
        // tested is the claims, not a signed-out token, which reads nothing.
        const sub = typeof claims['sub'] === 'string' ? claims['sub'] : null;
        const sessionId = sub === null ? null : await sessionClaimFor(client, sub, 'live', 'aal1');
        await client.query('set local role authenticated');
        await client.query(`select set_config('request.jwt.claims', $1, true)`, [
          JSON.stringify({ ...claims, ...(sessionId === null ? {} : { session_id: sessionId }) }),
        ]);
        const { rows } = await client.query<{ id: string }>(
          `select id from public.${table} where id = any($1::uuid[])`,
          [ids],
        );
        return rows.map((row) => row.id);
      } finally {
        await client.query('rollback');
        client.release();
      }
    };

    // A technician whose token claims management: still a technician.
    const technicianClaims = escalated(employees.technician.authUserId);
    expect(await readAs(technicianClaims, 'charges', [tenantA.chargeId, tenantB.chargeId])).toEqual(
      [],
    );
    expect(await readAs(technicianClaims, 'credit_notes', [tenantA.creditNoteId])).toEqual([]);
    expect(await readAs(technicianClaims, 'visits', [tenantB.visitId])).toEqual([]);

    // A customer whose token claims the other customer: still their own.
    const customerClaims = escalated(tenantA.siteEmployee.authUserId);
    expect(await readAs(customerClaims, 'sites', [tenantB.siteId])).toEqual([]);
    expect(await readAs(customerClaims, 'charges', [tenantA.chargeId])).toEqual([]);

    // No identity at all, only the claims: nothing.
    expect(await readAs(escalated(null), 'sites', [tenantA.siteId, tenantB.siteId])).toEqual([]);
    expect(await readAs(escalated(null), 'audit_log', [])).toEqual([]);

    // And the same caller without the extra claims sees what their account sees:
    // the probe is not vacuous.
    const plain = await asAuthUser(
      pool,
      tenantA.siteEmployee.authUserId,
      async (client) =>
        (await client.query(`select id from public.sites where id = $1`, [tenantA.siteId]))
          .rowCount,
    );
    expect(plain).toBe(1);
  });

  it('keeps the role on the database connection what the connection is, not what the claim says', async () => {
    const role = await asAuthUser(pool, world.employees.technician.authUserId, async (client) => {
      await client.query(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: world.employees.technician.authUserId, role: 'service_role' }),
      ]);
      const { rows } = await client.query<{ current_user: string; bypass: boolean }>(
        `select current_user, (select rolbypassrls from pg_roles where rolname = current_user) as bypass`,
      );
      return rows[0]!;
    });
    expect(role).toEqual({ current_user: 'authenticated', bypass: false });
  });
});
