import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import {
  ApiClientError,
  createOverage,
  getOverage,
  handOverageToManual,
  listOverages,
  recordManualOverageApproval,
  reviewOverage,
  runBilling,
  submitCustomerOverageDecision,
} from '@argaman/api-client';
import type { ApiClient, CurrentActor } from '@argaman/api-client';
import {
  canRaiseOverage,
  customerDecisionGate,
  describeRaisedOverage,
  readOverageDraft,
} from '@argaman/client-core';
import type { OverageDraft, OverageSourceRef } from '@argaman/client-core';

import { createTestApi } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  assignVisit,
  createCustomer,
  createCustomerUser,
  createEmployee,
  createSite,
  createSitePlan,
  createSosRequest,
  createTicket,
  createVisit,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * QA finding H2: an overage could be decided, reviewed and billed from the
 * product, but not raised — no client method, no form. So the start of the
 * flow had only ever been exercised by hand-written requests.
 *
 * Every step here goes through what a screen calls: the form is read by
 * `readOverageDraft`, the form is offered by `canRaiseOverage`, and every
 * request is made by the typed client — which builds the URL, the headers and
 * the idempotency key — against the real router and database. The flow runs
 * from a technician's form to a charge on the customer's account, by the
 * customer's route and by the office's, and stops wherever the rules say it
 * must.
 */

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let senior: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let colleague: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let siteEmployee: { customerUserId: string; authUserId: string };

let siteId: string;
let visitId: string;
let ticketId: string;

const DRAFT: OverageDraft = {
  minutes: '90',
  cost: '300',
  reason: 'תנור דרש פירוק מלא',
  emergencyProceed: false,
};

function employeeActor(
  person: { employeeId: string },
  role: 'owner_admin' | 'office_staff' | 'senior_technician' | 'technician',
): CurrentActor {
  return {
    actor_type: 'employee',
    id: person.employeeId,
    full_name: 'בדיקה',
    role,
    all_sites: true,
    site_ids: [],
    customer_id: null,
    customer_name: null,
  };
}

/** What the form does on submit: read it, then send it with one key for every retry. */
async function submitForm(
  client: ApiClient,
  source: OverageSourceRef,
  draft: OverageDraft = DRAFT,
  key: string = crypto.randomUUID(),
) {
  const read = readOverageDraft(source, draft, key);
  if (!read.ok) throw new Error(`the form refused its own input: ${read.message}`);
  return createOverage(client, read.body, { idempotencyKey: key });
}

async function refusal(work: Promise<unknown>): Promise<ApiClientError> {
  const thrown = await work.then(
    () => null,
    (error: unknown) => error,
  );
  expect(thrown).toBeInstanceOf(ApiClientError);
  return thrown as ApiClientError;
}

async function overageChargesFor(overageId: string) {
  const { rows } = await pool.query<{ amount: string; status: string }>(
    `select amount::text as amount, status::text as status
       from public.charges where charge_type = 'overage' and source_id = $1`,
    [overageId],
  );
  return rows;
}

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
});

afterAll(async () => {
  await truncateAll(pool);
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);

  ownerAdmin = await createEmployee(pool, 'owner_admin');
  officeStaff = await createEmployee(pool, 'office_staff');
  senior = await createEmployee(pool, 'senior_technician');
  technician = await createEmployee(pool, 'technician');
  colleague = await createEmployee(pool, 'technician', { fullName: 'טכנאי אחר' });

  const customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Bakery branch');
  const sitePlanId = await createSitePlan(pool, siteId, ownerAdmin.employeeId);
  visitId = await createVisit(pool, siteId, sitePlanId);
  await assignVisit(pool, visitId, technician.employeeId);
  ticketId = await createTicket(pool, siteId, {
    visitId,
    createdByEmployeeId: officeStaff.employeeId,
  });

  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
  siteEmployee = await createCustomerUser(pool, customerId, 'site_employee', {
    siteIds: [siteId],
  });
});

describe('who is offered the form', () => {
  it('matches who the server lets raise one', async () => {
    const source: OverageSourceRef = { kind: 'ticket', id: ticketId };
    const cases = [
      { person: ownerAdmin, role: 'owner_admin', own: false },
      { person: officeStaff, role: 'office_staff', own: false },
      { person: technician, role: 'technician', own: true },
      { person: colleague, role: 'technician', own: false },
      { person: senior, role: 'senior_technician', own: false },
    ] as const;

    for (const { person, role, own } of cases) {
      const offered = canRaiseOverage(employeeActor(person, role), { isOwnWork: own });
      const outcome = await submitForm(api.client(person.authUserId), source).then(
        () => 'created',
        (error: unknown) => (error instanceof ApiClientError ? error.code : 'unexpected'),
      );

      // Offered exactly when the server creates it; refused with a permission code otherwise.
      expect({ role, own, offered }).toEqual({ role, own, offered: outcome === 'created' });
      if (!offered) expect(['ROLE_NOT_PERMITTED', 'FORBIDDEN']).toContain(outcome);
    }
  });

  it('is never offered to a customer, and the server refuses one anyway', async () => {
    const customer: CurrentActor = {
      actor_type: 'customer_user',
      id: accountOwner.customerUserId,
      full_name: 'בעל חשבון',
      role: 'primary_account_owner',
      all_sites: false,
      site_ids: [siteId],
      customer_id: 'c',
      customer_name: 'Bakery',
    };
    expect(canRaiseOverage(customer, { isOwnWork: true })).toBe(false);
    expect(canRaiseOverage(null, { isOwnWork: true })).toBe(false);

    const error = await refusal(
      submitForm(api.client(accountOwner.authUserId), { kind: 'ticket', id: ticketId }),
    );
    expect(error.status).toBe(403);
  });

  it('refuses a technician on a colleague’s visit and SOS, not only their ticket', async () => {
    // The visit is the technician's; the SOS request is the colleague's.
    const sosId = await createSosRequest(pool, siteId, colleague.employeeId);

    const onVisit = await refusal(
      submitForm(api.client(colleague.authUserId), { kind: 'visit', id: visitId }),
    );
    expect(onVisit.code).toBe('FORBIDDEN');

    const onSos = await refusal(
      submitForm(api.client(technician.authUserId), { kind: 'sos_request', id: sosId }),
    );
    expect(onSos.code).toBe('FORBIDDEN');

    // Each may raise one on their own.
    const ownVisit = await submitForm(api.client(technician.authUserId), {
      kind: 'visit',
      id: visitId,
    });
    expect(ownVisit.visit_id).toBe(visitId);
    const own = await submitForm(api.client(colleague.authUserId), {
      kind: 'sos_request',
      id: sosId,
    });
    expect(own.sos_request_id).toBe(sosId);
  });

  it('refuses a request without a signed-in person', async () => {
    const error = await refusal(submitForm(api.client(null), { kind: 'ticket', id: ticketId }));
    expect(error.code).toBe('UNAUTHENTICATED');
  });
});

describe('the form', () => {
  it('refuses what the server would refuse, before sending anything', () => {
    const source: OverageSourceRef = { kind: 'ticket', id: ticketId };
    expect(readOverageDraft(source, { ...DRAFT, minutes: '1.5' })).toMatchObject({
      ok: false,
      field: 'minutes',
    });
    expect(readOverageDraft(source, { ...DRAFT, minutes: '90 דקות' })).toMatchObject({
      ok: false,
      field: 'minutes',
    });
    expect(readOverageDraft(source, { ...DRAFT, minutes: '0' })).toMatchObject({
      ok: false,
      field: 'minutes',
    });
    expect(readOverageDraft(source, { ...DRAFT, minutes: '1441' })).toMatchObject({
      ok: false,
      field: 'minutes',
    });
    expect(readOverageDraft(source, { ...DRAFT, cost: '300.555' })).toMatchObject({
      ok: false,
      field: 'cost',
    });
    expect(readOverageDraft(source, { ...DRAFT, cost: '' })).toMatchObject({
      ok: false,
      field: 'cost',
    });
    expect(readOverageDraft(source, { ...DRAFT, reason: '   ' })).toMatchObject({
      ok: false,
      field: 'reason',
    });
    expect(readOverageDraft({ kind: 'ticket', id: 'not-a-uuid' }, DRAFT)).toMatchObject({
      ok: false,
      field: 'source',
    });
  });

  it('sends exactly one source and the figures as typed', () => {
    const read = readOverageDraft({ kind: 'visit', id: visitId }, { ...DRAFT, cost: ' 300.50 ' });
    expect(read).toEqual({
      ok: true,
      body: {
        visit_id: visitId,
        estimated_extra_minutes: 90,
        estimated_extra_cost: '300.50',
        reason: DRAFT.reason,
        emergency_proceed: false,
        client_change_id: null,
      },
    });
  });

  it('cannot raise the same overage twice by submitting twice', async () => {
    const client = api.client(technician.authUserId);
    const key = crypto.randomUUID();
    const source: OverageSourceRef = { kind: 'ticket', id: ticketId };

    const first = await submitForm(client, source, DRAFT, key);
    const second = await submitForm(client, source, DRAFT, key);

    expect(second.id).toBe(first.id);
    const all = await listOverages(api.client(ownerAdmin.authUserId), { site_id: siteId });
    expect(all.items).toHaveLength(1);
  });
});

describe('from the form to a charge', () => {
  it('by the customer’s own approval, then management review, then billing', async () => {
    const raised = await submitForm(api.client(technician.authUserId), {
      kind: 'ticket',
      id: ticketId,
    });
    expect(raised.status).toBe('pending_customer_approval');
    expect(describeRaisedOverage(raised)).toContain('נשלחה לבעל החשבון לאישור');

    // Nothing is billable yet.
    await runBilling(api.client(ownerAdmin.authUserId), { site_id: siteId });
    expect(await overageChargesFor(raised.id)).toEqual([]);

    // The site employee is not asked and may not answer.
    expect(customerDecisionGate({ status: raised.status, role: 'site_employee' }).ok).toBe(false);
    await refusal(
      submitCustomerOverageDecision(api.client(siteEmployee.authUserId), raised.id, {
        decision: 'approved',
      }),
    );

    expect(customerDecisionGate({ status: raised.status, role: 'primary_account_owner' }).ok).toBe(
      true,
    );
    const approved = await submitCustomerOverageDecision(
      api.client(accountOwner.authUserId),
      raised.id,
      { decision: 'approved', expected_version: raised.version },
    );
    expect(approved.status).toBe('approved');

    // Approved is still not billable: management review is the last gate.
    await runBilling(api.client(ownerAdmin.authUserId), { site_id: siteId });
    expect(await overageChargesFor(raised.id)).toEqual([]);

    await refusal(reviewOverage(api.client(officeStaff.authUserId), raised.id));
    const reviewed = await reviewOverage(api.client(ownerAdmin.authUserId), raised.id, {
      note: 'תקין',
      expected_version: approved.version,
    });
    expect(reviewed.status).toBe('management_reviewed');
    expect(reviewed.management_reviewed_at).not.toBeNull();

    const run = await runBilling(api.client(ownerAdmin.authUserId), { site_id: siteId });
    expect(run.issued.filter((charge) => charge.charge_type === 'overage')).toEqual([
      expect.objectContaining({ source_id: raised.id, amount: '300.00' }),
    ]);
    expect(await overageChargesFor(raised.id)).toEqual([
      expect.objectContaining({ amount: '300.00' }),
    ]);

    const detail = await getOverage(api.client(ownerAdmin.authUserId), raised.id);
    expect(detail.approvals).toEqual([
      expect.objectContaining({
        approval_channel: 'customer_digital',
        decision: 'approved',
        rate_at_time_of_approval: '200.00',
      }),
    ]);
  });

  it('by the office recording an answer that came by telephone', async () => {
    const raised = await submitForm(api.client(officeStaff.authUserId), {
      kind: 'visit',
      id: visitId,
    });

    const handed = await handOverageToManual(api.client(officeStaff.authUserId), raised.id, {
      note: 'הלקוח לא ענה באפליקציה',
    });
    expect(handed.status).toBe('pending_manual_approval');

    const recorded = await recordManualOverageApproval(
      api.client(officeStaff.authUserId),
      raised.id,
      {
        decision: 'approved',
        note: 'אושר בטלפון מול בעל החשבון',
        expected_version: handed.version,
      },
    );
    expect(recorded.status).toBe('approved');

    await reviewOverage(api.client(ownerAdmin.authUserId), raised.id);
    const run = await runBilling(api.client(ownerAdmin.authUserId), { site_id: siteId });

    expect(run.issued.filter((charge) => charge.charge_type === 'overage')).toEqual([
      expect.objectContaining({ source_id: raised.id, amount: '300.00' }),
    ]);
  });

  it('stops at a rejection: never reviewed, never billed', async () => {
    const raised = await submitForm(api.client(technician.authUserId), {
      kind: 'ticket',
      id: ticketId,
    });
    const rejected = await submitCustomerOverageDecision(
      api.client(accountOwner.authUserId),
      raised.id,
      { decision: 'rejected', note: 'לא סוכם מראש' },
    );
    expect(rejected.status).toBe('rejected');

    const error = await refusal(reviewOverage(api.client(ownerAdmin.authUserId), raised.id));
    expect(error.status).toBeGreaterThanOrEqual(400);

    await runBilling(api.client(ownerAdmin.authUserId), { site_id: siteId });
    expect(await overageChargesFor(raised.id)).toEqual([]);
  });

  it('records time inside the tolerance without asking anyone, and never bills it', async () => {
    const raised = await submitForm(
      api.client(technician.authUserId),
      { kind: 'ticket', id: ticketId },
      { ...DRAFT, minutes: '15', cost: '0' },
    );

    expect(raised).toMatchObject({ tolerance_applied: true, status: 'approved' });
    expect(describeRaisedOverage(raised)).toContain('אינה דורשת אישור ואינה מחויבת');

    await reviewOverage(api.client(ownerAdmin.authUserId), raised.id);
    await runBilling(api.client(ownerAdmin.authUserId), { site_id: siteId });
    expect(await overageChargesFor(raised.id)).toEqual([]);
  });

  it('turns a decision made against a stale screen into a version conflict', async () => {
    const raised = await submitForm(api.client(technician.authUserId), {
      kind: 'ticket',
      id: ticketId,
    });
    await handOverageToManual(api.client(officeStaff.authUserId), raised.id);

    const error = await refusal(
      submitCustomerOverageDecision(api.client(accountOwner.authUserId), raised.id, {
        decision: 'approved',
        expected_version: raised.version,
      }),
    );
    expect(error.code).toBe('VERSION_CONFLICT');
    expect(error.current).toMatchObject({ status: 'pending_manual_approval' });
  });
});
