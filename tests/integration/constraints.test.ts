import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createPool } from '../helpers/database.ts';
import {
  addAfterPhoto,
  assignVisit,
  createCustomer,
  createCustomerUser,
  createEmployee,
  createLead,
  createSite,
  createSitePlan,
  createSosRequest,
  createTicket,
  createVisit,
  seedTenant,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * Proves the integrity rules ERD.md section 13 and STATE_MACHINES.md require
 * are enforced by the database, not only by the code that usually writes to it.
 *
 * Doc 2 section 19.9 is explicit that constraints belong in the schema rather
 * than in the application alone. Each test here writes directly to the tables,
 * bypassing every service, and asserts the database still refuses.
 */
let pool: Pool;
let ownerAdminId: string;
let technicianId: string;

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
  ownerAdminId = (await createEmployee(pool, 'owner_admin')).employeeId;
  technicianId = (await createEmployee(pool, 'technician')).employeeId;
});

async function expectRejected(operation: Promise<unknown>, matcher: RegExp): Promise<void> {
  await expect(operation).rejects.toThrow(matcher);
}

describe('money is never negative', () => {
  it('rejects a negative charge amount', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    await expectRejected(
      pool.query(
        `insert into public.charges (site_id, charge_type, source_id, amount, plan_snapshot, billing_period_start, billing_period_end)
         values ($1, 'plan_monthly', $2, -1, '{}'::jsonb, '2026-01-01', '2026-01-31')`,
        [tenant.siteId, tenant.sitePlanId],
      ),
      /charges_amount_non_negative/,
    );
  });

  it('rejects a negative credit note amount', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    await expectRejected(
      pool.query(
        `insert into public.credit_notes (site_id, amount, reason, issued_by_employee_id)
         values ($1, -50, 'bad', $2)`,
        [tenant.siteId, ownerAdminId],
      ),
      /credit_notes_amount_non_negative/,
    );
  });

  it('rejects a negative plan price', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    await expectRejected(
      createSitePlan(pool, tenant.siteId, ownerAdminId, {
        monthlyPrice: '-1.00',
        validFrom: '2030-01-01',
      }),
      /site_plans_price_non_negative/,
    );
  });
});

describe('polymorphic ownership is exactly one', () => {
  it('rejects a ticket with two creators', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    await expectRejected(
      pool.query(
        `insert into public.tickets
           (site_id, title, status, created_by_type,
            created_by_customer_user_id, created_by_employee_id)
         values ($1, 'two creators', 'open', 'employee', $2, $3)`,
        [tenant.siteId, tenant.ownerCustomerUserId, ownerAdminId],
      ),
      /tickets_exactly_one_creator/,
    );
  });

  it('rejects a ticket with no creator', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    await expectRejected(
      pool.query(
        `insert into public.tickets (site_id, title, status, created_by_type)
         values ($1, 'no creator', 'open', 'employee')`,
        [tenant.siteId],
      ),
      /tickets_exactly_one_creator|tickets_creator_type_matches/,
    );
  });

  it('rejects a creator type that disagrees with the id that is set', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    await expectRejected(
      pool.query(
        `insert into public.tickets
           (site_id, title, status, created_by_type, created_by_employee_id)
         values ($1, 'mismatched', 'open', 'customer_user', $2)`,
        [tenant.siteId, ownerAdminId],
      ),
      /tickets_creator_type_matches/,
    );
  });

  it('rejects an overage with two sources', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    const visitId = await createVisit(pool, tenant.siteId, tenant.sitePlanId);
    const ticketId = await createTicket(pool, tenant.siteId, {
      visitId,
      status: 'assigned_to_visit',
      createdByEmployeeId: ownerAdminId,
    });
    await expectRejected(
      pool.query(
        `insert into public.time_overages
           (visit_id, ticket_id, site_id, estimated_extra_minutes, estimated_extra_cost,
            reason, created_by_employee_id)
         values ($1, $2, $3, 30, 100, 'both', $4)`,
        [visitId, ticketId, tenant.siteId, technicianId],
      ),
      /time_overages_exactly_one_source/,
    );
  });

  it('rejects an overage with no source', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    await expectRejected(
      pool.query(
        `insert into public.time_overages
           (site_id, estimated_extra_minutes, estimated_extra_cost, reason, created_by_employee_id)
         values ($1, 30, 100, 'none', $2)`,
        [tenant.siteId, technicianId],
      ),
      /time_overages_exactly_one_source/,
    );
  });
});

describe('unique assignment rules', () => {
  it('refuses to assign the same technician to a visit twice', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    const visitId = await createVisit(pool, tenant.siteId, tenant.sitePlanId);
    await assignVisit(pool, visitId, technicianId);
    await expectRejected(
      assignVisit(pool, visitId, technicianId, 'assisting'),
      /visit_assignments_unique/,
    );
  });

  it('refuses duplicate site access for one customer user', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    await expectRejected(
      pool.query(
        `insert into public.customer_user_site_access (customer_user_id, site_id)
         values ($1, $2)`,
        [tenant.siteEmployeeCustomerUserId, tenant.siteId],
      ),
      /customer_user_site_access_unique/,
    );
  });
});

describe('idempotency backstop', () => {
  it('refuses a second ticket with the same client_change_id', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    const clientChangeId = randomUUID();
    await createTicket(pool, tenant.siteId, {
      createdByEmployeeId: ownerAdminId,
      clientChangeId,
    });
    await expectRejected(
      createTicket(pool, tenant.siteId, {
        createdByEmployeeId: ownerAdminId,
        clientChangeId,
        title: 'replayed request',
      }),
      /tickets_client_change_id_unique/,
    );
  });

  it('still allows many tickets with no client_change_id', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    await createTicket(pool, tenant.siteId, { createdByEmployeeId: ownerAdminId });
    await createTicket(pool, tenant.siteId, { createdByEmployeeId: ownerAdminId });
    const { rows } = await pool.query<{ count: string }>(
      `select count(*) as count from public.tickets where site_id = $1`,
      [tenant.siteId],
    );
    expect(Number(rows[0]!.count)).toBe(2);
  });
});

describe('tenant boundaries', () => {
  it('refuses site access spanning two customers', async () => {
    const tenantA = await seedTenant(pool, ownerAdminId, 'A');
    const tenantB = await seedTenant(pool, ownerAdminId, 'B');
    await expectRejected(
      pool.query(
        `insert into public.customer_user_site_access (customer_user_id, site_id)
         values ($1, $2)`,
        [tenantA.siteEmployeeCustomerUserId, tenantB.siteId],
      ),
      /Cross-tenant access denied/,
    );
  });

  it('refuses a charge whose source belongs to another site', async () => {
    const tenantA = await seedTenant(pool, ownerAdminId, 'A');
    const tenantB = await seedTenant(pool, ownerAdminId, 'B');
    await expectRejected(
      pool.query(
        `insert into public.charges (site_id, charge_type, source_id, amount, plan_snapshot, billing_period_start, billing_period_end)
         values ($1, 'plan_monthly', $2, 100, '{}'::jsonb, '2026-01-01', '2026-01-31')`,
        [tenantA.siteId, tenantB.sitePlanId],
      ),
      /does not match the site of its source/,
    );
  });

  it('refuses a charge naming a source that does not exist', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    await expectRejected(
      pool.query(
        `insert into public.charges (site_id, charge_type, source_id, amount, plan_snapshot)
         values ($1, 'sos', $2, 100, '{}'::jsonb)`,
        [tenant.siteId, randomUUID()],
      ),
      /Charge source not found/,
    );
  });

  it('refuses a credit note attached to another site’s charge', async () => {
    const tenantA = await seedTenant(pool, ownerAdminId, 'A');
    const tenantB = await seedTenant(pool, ownerAdminId, 'B');
    const { rows } = await pool.query<{ id: string }>(
      `insert into public.charges (site_id, charge_type, source_id, amount, plan_snapshot, billing_period_start, billing_period_end)
       values ($1, 'plan_monthly', $2, 100, '{}'::jsonb, '2026-01-01', '2026-01-31') returning id`,
      [tenantA.siteId, tenantA.sitePlanId],
    );
    await expectRejected(
      pool.query(
        `insert into public.credit_notes (site_id, related_charge_id, amount, reason,
                                          issued_by_employee_id)
         values ($1, $2, 50, 'goodwill', $3)`,
        [tenantB.siteId, rows[0]!.id, ownerAdminId],
      ),
      /does not match the site of charge/,
    );
  });

  it('derives an overage site from its source rather than trusting the caller', async () => {
    const tenantA = await seedTenant(pool, ownerAdminId, 'A');
    const tenantB = await seedTenant(pool, ownerAdminId, 'B');
    const visitId = await createVisit(pool, tenantA.siteId, tenantA.sitePlanId);

    const { rows } = await pool.query<{ site_id: string }>(
      `insert into public.time_overages
         (visit_id, site_id, estimated_extra_minutes, estimated_extra_cost,
          reason, created_by_employee_id)
       values ($1, $2, 30, 100, 'overran', $3)
       returning site_id`,
      // A caller claiming the wrong site is corrected, not obeyed.
      [visitId, tenantB.siteId, technicianId],
    );
    expect(rows[0]!.site_id).toBe(tenantA.siteId);
  });
});

describe('plan versioning', () => {
  it('refuses two plan versions covering the same day', async () => {
    const customerId = await createCustomer(pool, 'Overlap');
    const siteId = await createSite(pool, customerId, 'Overlap site');
    await createSitePlan(pool, siteId, ownerAdminId, {
      validFrom: '2026-01-01',
      validTo: '2026-06-01',
    });
    await expectRejected(
      createSitePlan(pool, siteId, ownerAdminId, {
        validFrom: '2026-03-01',
        validTo: '2026-09-01',
      }),
      /site_plans_no_overlapping_versions/,
    );
  });

  it('allows a new version starting the day the previous one ends', async () => {
    const customerId = await createCustomer(pool, 'Adjacent');
    const siteId = await createSite(pool, customerId, 'Adjacent site');
    await createSitePlan(pool, siteId, ownerAdminId, {
      validFrom: '2026-01-01',
      validTo: '2026-06-01',
    });
    await expect(
      createSitePlan(pool, siteId, ownerAdminId, { validFrom: '2026-06-01' }),
    ).resolves.toBeTruthy();
  });

  it('refuses two open-ended versions for the same site', async () => {
    const customerId = await createCustomer(pool, 'Two current');
    const siteId = await createSite(pool, customerId, 'Two current site');
    await createSitePlan(pool, siteId, ownerAdminId, { validFrom: '2026-01-01' });
    await expectRejected(
      createSitePlan(pool, siteId, ownerAdminId, { validFrom: '2027-01-01' }),
      /site_plans_one_current_per_site|site_plans_no_overlapping_versions/,
    );
  });

  it('refuses a validity window that ends before it starts', async () => {
    const customerId = await createCustomer(pool, 'Backwards');
    const siteId = await createSite(pool, customerId, 'Backwards site');
    await expectRejected(
      createSitePlan(pool, siteId, ownerAdminId, {
        validFrom: '2026-06-01',
        validTo: '2026-01-01',
      }),
      /site_plans_valid_range/,
    );
  });

  it('refuses a guaranteed visit minimum on a standard plan', async () => {
    const customerId = await createCustomer(pool, 'Standard');
    const siteId = await createSite(pool, customerId, 'Standard site');
    await expectRejected(
      createSitePlan(pool, siteId, ownerAdminId, {
        planType: 'standard',
        minVisitsGuaranteed: 2,
      }),
      /site_plans_min_visits_frozen_only/,
    );
  });
});

describe('append-only tables', () => {
  it('refuses to update an audit log entry', async () => {
    await pool.query(
      `insert into public.audit_log (actor_type, actor_employee_id, action, entity_type)
       values ('employee', $1, 'plan.changed', 'site_plans')`,
      [ownerAdminId],
    );
    await expectRejected(
      pool.query(`update public.audit_log set action = 'tampered'`),
      /append-only/,
    );
  });

  it('refuses to delete an audit log entry', async () => {
    await pool.query(
      `insert into public.audit_log (actor_type, actor_employee_id, action, entity_type)
       values ('employee', $1, 'charge.created', 'charges')`,
      [ownerAdminId],
    );
    await expectRejected(pool.query(`delete from public.audit_log`), /append-only/);
  });

  it('refuses to rewrite ticket status history', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    const ticketId = await createTicket(pool, tenant.siteId, {
      createdByEmployeeId: ownerAdminId,
    });
    await pool.query(
      `insert into public.ticket_status_history
         (ticket_id, to_status, changed_by_type, changed_by_employee_id)
       values ($1, 'open', 'employee', $2)`,
      [ticketId, ownerAdminId],
    );
    await expectRejected(
      pool.query(`update public.ticket_status_history set to_status = 'done'`),
      /append-only/,
    );
  });

  it('refuses to delete a charge', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    await pool.query(
      `insert into public.charges (site_id, charge_type, source_id, amount, plan_snapshot, billing_period_start, billing_period_end)
       values ($1, 'plan_monthly', $2, 100, '{}'::jsonb, '2026-01-01', '2026-01-31')`,
      [tenant.siteId, tenant.sitePlanId],
    );
    await expectRejected(pool.query(`delete from public.charges`), /never deletes/);
  });
});

describe('terminal states', () => {
  it('refuses to reopen a completed ticket', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    const visitId = await createVisit(pool, tenant.siteId, tenant.sitePlanId);
    const ticketId = await createTicket(pool, tenant.siteId, {
      visitId,
      status: 'in_progress',
      createdByEmployeeId: ownerAdminId,
    });
    await addAfterPhoto(pool, ticketId, technicianId);
    await pool.query(`update public.tickets set status = 'done' where id = $1`, [ticketId]);

    await expectRejected(
      pool.query(`update public.tickets set status = 'open' where id = $1`, [ticketId]),
      /terminal status/,
    );
  });

  it('refuses to revive a cancelled visit', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    const visitId = await createVisit(pool, tenant.siteId, tenant.sitePlanId);
    await pool.query(
      `update public.visits set status = 'cancelled', cancelled_at = now() where id = $1`,
      [visitId],
    );
    await expectRejected(
      pool.query(`update public.visits set status = 'scheduled' where id = $1`, [visitId]),
      /terminal status/,
    );
  });

  it('refuses to mark a paid charge unpaid again', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    const { rows } = await pool.query<{ id: string }>(
      `insert into public.charges (site_id, charge_type, source_id, amount, plan_snapshot,
                                   status, paid_at, billing_period_start, billing_period_end)
       values ($1, 'plan_monthly', $2, 100, '{}'::jsonb, 'paid', now(), '2026-01-01', '2026-01-31')
       returning id`,
      [tenant.siteId, tenant.sitePlanId],
    );
    await expectRejected(
      pool.query(`update public.charges set status = 'unpaid' where id = $1`, [rows[0]!.id]),
      /terminal status/,
    );
  });

  it('refuses to reopen a resolved SOS request', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    const sosId = await createSosRequest(pool, tenant.siteId, technicianId, {
      createdByEmployeeId: ownerAdminId,
    });
    await pool.query(
      `update public.sos_requests
          set status = 'resolved', resolved_at = now(), claimed_by_employee_id = $2
        where id = $1`,
      [sosId, technicianId],
    );
    await expectRejected(
      pool.query(`update public.sos_requests set status = 'claimed' where id = $1`, [sosId]),
      /terminal status/,
    );
  });
});

describe('optimistic concurrency', () => {
  it('increments a ticket version on every update', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    const ticketId = await createTicket(pool, tenant.siteId, {
      createdByEmployeeId: ownerAdminId,
    });

    const initial = await pool.query<{ version: number }>(
      `select version from public.tickets where id = $1`,
      [ticketId],
    );
    expect(initial.rows[0]!.version).toBe(1);

    await pool.query(`update public.tickets set title = 'renamed' where id = $1`, [ticketId]);
    const afterFirst = await pool.query<{ version: number }>(
      `select version from public.tickets where id = $1`,
      [ticketId],
    );
    expect(afterFirst.rows[0]!.version).toBe(2);
  });

  it('ignores a version supplied by the caller', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    const ticketId = await createTicket(pool, tenant.siteId, {
      createdByEmployeeId: ownerAdminId,
    });
    // A client trying to hold the version still, or jump it forward, gets
    // neither: the server owns this column.
    await pool.query(`update public.tickets set version = 99 where id = $1`, [ticketId]);
    const { rows } = await pool.query<{ version: number }>(
      `select version from public.tickets where id = $1`,
      [ticketId],
    );
    expect(rows[0]!.version).toBe(2);
  });

  it('lets a stale update find no row to change', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    const ticketId = await createTicket(pool, tenant.siteId, {
      createdByEmployeeId: ownerAdminId,
    });
    await pool.query(`update public.tickets set title = 'first' where id = $1`, [ticketId]);

    // This is the shape of the optimistic check the sync endpoint performs: the
    // client submits the version it last saw, and zero affected rows means the
    // server has moved on.
    const stale = await pool.query(
      `update public.tickets set title = 'second' where id = $1 and version = $2`,
      [ticketId, 1],
    );
    expect(stale.rowCount).toBe(0);
  });
});

describe('ticket completion requires a photo', () => {
  it('refuses to complete a ticket with no after photo', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    const visitId = await createVisit(pool, tenant.siteId, tenant.sitePlanId);
    const ticketId = await createTicket(pool, tenant.siteId, {
      visitId,
      status: 'in_progress',
      createdByEmployeeId: ownerAdminId,
    });
    await expectRejected(
      pool.query(`update public.tickets set status = 'done' where id = $1`, [ticketId]),
      /without an "after" photo/,
    );
  });

  it('refuses when the only photo is tagged before', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    const visitId = await createVisit(pool, tenant.siteId, tenant.sitePlanId);
    const ticketId = await createTicket(pool, tenant.siteId, {
      visitId,
      status: 'in_progress',
      createdByEmployeeId: ownerAdminId,
    });
    await pool.query(
      `insert into public.ticket_attachments
         (ticket_id, uploaded_by_employee_id, file_path, file_type, file_size_bytes, tag)
       values ($1, $2, 'before.jpg', 'image/jpeg', 100, 'before')`,
      [ticketId, technicianId],
    );
    await expectRejected(
      pool.query(`update public.tickets set status = 'done' where id = $1`, [ticketId]),
      /without an "after" photo/,
    );
  });

  it('accepts a photo whose upload is still queued, so offline completion works', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    const visitId = await createVisit(pool, tenant.siteId, tenant.sitePlanId);
    const ticketId = await createTicket(pool, tenant.siteId, {
      visitId,
      status: 'in_progress',
      createdByEmployeeId: ownerAdminId,
    });
    await addAfterPhoto(pool, ticketId, technicianId, 'pending');
    await expect(
      pool.query(`update public.tickets set status = 'done' where id = $1`, [ticketId]),
    ).resolves.toBeTruthy();
  });
});

describe('ticket lifecycle constraints', () => {
  it('refuses an assigned ticket with no visit', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    await expectRejected(
      createTicket(pool, tenant.siteId, {
        status: 'assigned_to_visit',
        createdByEmployeeId: ownerAdminId,
      }),
      /tickets_requires_visit_once_assigned/,
    );
  });

  it('allows an open ticket with no visit yet', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    await expect(
      createTicket(pool, tenant.siteId, { status: 'open', createdByEmployeeId: ownerAdminId }),
    ).resolves.toBeTruthy();
  });

  it('refuses an incomplete ticket with no reason', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    const visitId = await createVisit(pool, tenant.siteId, tenant.sitePlanId);
    const ticketId = await createTicket(pool, tenant.siteId, {
      visitId,
      status: 'in_progress',
      createdByEmployeeId: ownerAdminId,
    });
    await expectRejected(
      pool.query(`update public.tickets set status = 'incomplete' where id = $1`, [ticketId]),
      /tickets_incomplete_has_reason/,
    );
  });
});

describe('financial invariants', () => {
  it('refuses a partial payment', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    const { rows } = await pool.query<{ id: string }>(
      `insert into public.charges (site_id, charge_type, source_id, amount, vat_amount,
                                   plan_snapshot, billing_period_start, billing_period_end)
       values ($1, 'plan_monthly', $2, 1000, 180, '{}'::jsonb, '2026-01-01', '2026-01-31') returning id`,
      [tenant.siteId, tenant.sitePlanId],
    );
    await expectRejected(
      pool.query(
        `insert into public.payments (charge_id, amount, method, recorded_by_employee_id)
         values ($1, 500, 'bank_transfer', $2)`,
        [rows[0]!.id, ownerAdminId],
      ),
      /Partial payments are not supported/,
    );
  });

  it('accepts a payment settling the charge in full including VAT', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    const { rows } = await pool.query<{ id: string }>(
      `insert into public.charges (site_id, charge_type, source_id, amount, vat_amount,
                                   plan_snapshot, billing_period_start, billing_period_end)
       values ($1, 'plan_monthly', $2, 1000, 180, '{}'::jsonb, '2026-01-01', '2026-01-31') returning id`,
      [tenant.siteId, tenant.sitePlanId],
    );
    await expect(
      pool.query(
        `insert into public.payments (charge_id, amount, method, recorded_by_employee_id)
         values ($1, 1180, 'bank_transfer', $2)`,
        [rows[0]!.id, ownerAdminId],
      ),
    ).resolves.toBeTruthy();
  });

  it('refuses a second payment against the same charge', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    const { rows } = await pool.query<{ id: string }>(
      `insert into public.charges (site_id, charge_type, source_id, amount, plan_snapshot, billing_period_start, billing_period_end)
       values ($1, 'plan_monthly', $2, 500, '{}'::jsonb, '2026-01-01', '2026-01-31') returning id`,
      [tenant.siteId, tenant.sitePlanId],
    );
    await pool.query(
      `insert into public.payments (charge_id, amount, method, recorded_by_employee_id)
       values ($1, 500, 'cash', $2)`,
      [rows[0]!.id, ownerAdminId],
    );
    await expectRejected(
      pool.query(
        `insert into public.payments (charge_id, amount, method, recorded_by_employee_id)
         values ($1, 500, 'cash', $2)`,
        [rows[0]!.id, ownerAdminId],
      ),
      /payments_one_per_charge/,
    );
  });

  it('refuses to charge an overage that has not been management reviewed', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    const visitId = await createVisit(pool, tenant.siteId, tenant.sitePlanId);
    const { rows } = await pool.query<{ id: string }>(
      `insert into public.time_overages
         (visit_id, site_id, estimated_extra_minutes, estimated_extra_cost, reason,
          created_by_employee_id, status)
       values ($1, $2, 45, 300, 'extra work', $3, 'approved')
       returning id`,
      [visitId, tenant.siteId, technicianId],
    );
    await expectRejected(
      pool.query(
        `insert into public.charges (site_id, charge_type, source_id, amount, plan_snapshot)
         values ($1, 'overage', $2, 300, '{}'::jsonb)`,
        [tenant.siteId, rows[0]!.id],
      ),
      /not management_reviewed/,
    );
  });

  it('allows charging an overage once management has reviewed it', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    const visitId = await createVisit(pool, tenant.siteId, tenant.sitePlanId);
    const { rows } = await pool.query<{ id: string }>(
      `insert into public.time_overages
         (visit_id, site_id, estimated_extra_minutes, estimated_extra_cost, reason,
          created_by_employee_id, status, management_reviewed_by_employee_id,
          management_reviewed_at)
       values ($1, $2, 45, 300, 'extra work', $3, 'management_reviewed', $4, now())
       returning id`,
      [visitId, tenant.siteId, technicianId, ownerAdminId],
    );
    await expect(
      pool.query(
        `insert into public.charges (site_id, charge_type, source_id, amount, plan_snapshot)
         values ($1, 'overage', $2, 300, '{}'::jsonb)`,
        [tenant.siteId, rows[0]!.id],
      ),
    ).resolves.toBeTruthy();
  });

  it('refuses a management-reviewed overage with no reviewer recorded', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    const visitId = await createVisit(pool, tenant.siteId, tenant.sitePlanId);
    await expectRejected(
      pool.query(
        `insert into public.time_overages
           (visit_id, site_id, estimated_extra_minutes, estimated_extra_cost, reason,
            created_by_employee_id, status)
         values ($1, $2, 45, 300, 'extra', $3, 'management_reviewed')`,
        [visitId, tenant.siteId, technicianId],
      ),
      /time_overages_reviewed_has_reviewer/,
    );
  });
});

describe('quotes', () => {
  it('refuses to record a non-standard quote as accepted without management approval', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    await expectRejected(
      pool.query(
        `insert into public.quotes
           (site_id, source, description, is_standard, outcome, agreed_price,
            closed_by_employee_id, created_by_employee_id)
         values ($1, 'technician_identified', 'custom work', false, 'accepted', 5000, $2, $2)`,
        [tenant.siteId, ownerAdminId],
      ),
      /quotes_non_standard_requires_approval/,
    );
  });

  it('accepts a non-standard quote once management has approved it', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    await expect(
      pool.query(
        `insert into public.quotes
           (site_id, source, description, is_standard, outcome, agreed_price,
            management_approved_by, management_approved_at, closed_by_employee_id,
            created_by_employee_id)
         values ($1, 'technician_identified', 'custom work', false, 'accepted', 5000,
                 $2, now(), $2, $2)`,
        [tenant.siteId, ownerAdminId],
      ),
    ).resolves.toBeTruthy();
  });

  it('refuses an accepted quote with no agreed price', async () => {
    const tenant = await seedTenant(pool, ownerAdminId);
    await expectRejected(
      pool.query(
        `insert into public.quotes
           (site_id, source, description, is_standard, outcome, closed_by_employee_id,
            created_by_employee_id)
         values ($1, 'customer_requested', 'standard work', true, 'accepted', $2, $2)`,
        [tenant.siteId, ownerAdminId],
      ),
      /quotes_accepted_has_price/,
    );
  });
});

describe('super-admin override', () => {
  it('refuses the tenant-boundary override on a non-owner role', async () => {
    await expectRejected(
      createEmployee(pool, 'office_staff', { override: true }),
      /employees_override_is_owner_admin_only/,
    );
  });

  it('allows it on owner_admin', async () => {
    await expect(createEmployee(pool, 'owner_admin', { override: true })).resolves.toBeTruthy();
  });
});

describe('customer users', () => {
  it('refuses two customer users sharing one auth identity', async () => {
    const customerId = await createCustomer(pool, 'Shared identity');
    const { authUserId } = await createCustomerUser(pool, customerId, 'primary_account_owner');
    await expectRejected(
      pool.query(
        `insert into public.customer_users (customer_id, auth_user_id, role, full_name)
         values ($1, $2, 'site_employee', 'duplicate')`,
        [customerId, authUserId],
      ),
      /customer_users_auth_user_id_key/,
    );
  });

  it('refuses an employee and a customer user sharing one auth identity', async () => {
    const customerId = await createCustomer(pool, 'Mixed identity');
    const { authUserId } = await createCustomerUser(pool, customerId, 'primary_account_owner');
    await expectRejected(
      pool.query(
        `insert into public.employees (auth_user_id, role, full_name)
         values ($1, 'technician', 'impossible')`,
        [authUserId],
      ),
      /already belongs to a customer user/,
    );
  });
});

describe('the external identity of an imported record', () => {
  /*
   * QA finding D7. The importer's idempotence — a second import of the same
   * export creates nothing — stands on two partial unique indexes. The service
   * checks first, but a check is not a guarantee under concurrency, so the
   * indexes themselves are tested here by writing straight past the service.
   */

  async function leadWithIdentity(source: string | null, externalId: string | null) {
    const id = await createLead(pool, ownerAdminId);
    await pool.query(
      `update public.leads set external_source = $2, external_id = $3 where id = $1`,
      [id, source, externalId],
    );
    return id;
  }

  async function activityWithIdentity(
    leadId: string,
    source: string | null,
    externalId: string | null,
  ) {
    await pool.query(
      `insert into public.lead_activities
         (lead_id, activity_type, actor_employee_id, body, external_source, external_id)
       values ($1, 'note_added', $2, 'ייבוא', $3, $4)`,
      [leadId, ownerAdminId, source, externalId],
    );
  }

  it('refuses two leads with the same identity in the same source', async () => {
    await leadWithIdentity('airtable', 'recLEAD1');
    await expectRejected(
      leadWithIdentity('airtable', 'recLEAD1'),
      /leads_external_identity_unique/,
    );
  });

  it('allows the same external id from a different source', async () => {
    await leadWithIdentity('airtable', 'recLEAD1');
    await expect(leadWithIdentity('sheets', 'recLEAD1')).resolves.toBeTypeOf('string');
  });

  it('places no limit on leads that were never imported', async () => {
    await leadWithIdentity(null, null);
    await leadWithIdentity(null, null);
    const { rows } = await pool.query<{ n: number }>(
      `select count(*)::int as n from public.leads where external_id is null`,
    );
    expect(rows[0]!.n).toBe(2);
  });

  it('refuses half an identity, a blank id, and a source that is not a slug', async () => {
    await expectRejected(leadWithIdentity('airtable', null), /leads_external_identity_pair/);
    await expectRejected(leadWithIdentity('airtable', '   '), /leads_external_id_not_blank/);
    await expectRejected(leadWithIdentity('Air Table', 'rec1'), /leads_external_source_shape/);
  });

  it('refuses two timeline entries with the same identity in the same source', async () => {
    const leadId = await leadWithIdentity('airtable', 'recLEAD1');
    await activityWithIdentity(leadId, 'airtable', 'recACT1');
    await expectRejected(
      activityWithIdentity(leadId, 'airtable', 'recACT1'),
      /lead_activities_external_identity_unique/,
    );
    await expect(activityWithIdentity(leadId, 'sheets', 'recACT1')).resolves.toBeUndefined();
    await expect(activityWithIdentity(leadId, null, null)).resolves.toBeUndefined();
    await expect(activityWithIdentity(leadId, null, null)).resolves.toBeUndefined();
  });
});
