import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createPool } from '../helpers/database.ts';
import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import {
  createCustomer,
  createCustomerUser,
  createEmployee,
  createSite,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * Creating a person, and sending them a way back in.
 *
 * The boundary rather than the provider. What is exercised here is every
 * decision this system makes — who may invite, which address is used, the
 * order the identity and the record are created in, what is written to the
 * audit log, and what a deployment with no adapter does. Whether Supabase then
 * delivers the e-mail is Supabase's behaviour and is verified on Staging.
 *
 * The property that matters most is the one that is easiest to miss: **no
 * password appears anywhere in this flow, in either direction.** There is no
 * parameter for one, nothing is generated, and nothing is stored. An
 * invitation and a reset are both a link the provider sends to the address on
 * the record.
 */

let pool: Pool;
let api: TestApi;
/** The same suite against a deployment that has no identity adapter at all. */
let unconfigured: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let customerId: string;
let siteId: string;

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
  unconfigured = createTestApi(pool, { withoutIdentity: true });
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
  api.identity.invitations.length = 0;
  api.identity.resets.length = 0;

  ownerAdmin = await createEmployee(pool, 'owner_admin');
  officeStaff = await createEmployee(pool, 'office_staff');
  technician = await createEmployee(pool, 'technician');

  customerId = await createCustomer(pool, 'מאפיית הבוקר');
  siteId = await createSite(pool, customerId, 'סניף רחביה');
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
});

const inviteEmployee = (as: string, body: Record<string, unknown> = {}, client: TestApi = api) =>
  client.post(
    '/employees/invite',
    { email: 'new.tech@example.test', full_name: 'טכנאי חדש', role: 'technician', ...body },
    { as },
  );

const inviteCustomerUser = (
  as: string,
  body: Record<string, unknown> = {},
  client: TestApi = api,
) =>
  client.post(
    '/customer-users/invite',
    {
      customer_id: customerId,
      email: 'colleague@example.test',
      full_name: 'עובד באתר',
      role: 'site_employee',
      site_ids: [siteId],
      ...body,
    },
    { as },
  );

describe('inviting a member of staff', () => {
  it('creates the identity and the record together', async () => {
    const result = expectData<{ employee_id: string; invited: boolean }>(
      await inviteEmployee(ownerAdmin.authUserId),
    );

    expect(result.invited).toBe(true);
    expect(api.identity.invitations).toEqual([
      { email: 'new.tech@example.test', fullName: 'טכנאי חדש' },
    ]);

    const { rows } = await pool.query<{ role: string; auth_user_id: string }>(
      `select role::text as role, auth_user_id from public.employees where id = $1`,
      [result.employee_id],
    );
    expect(rows[0]!.role).toBe('technician');
    expect(rows[0]!.auth_user_id).toBeTruthy();
  });

  it('never carries a password, in either direction', async () => {
    const response = await inviteEmployee(ownerAdmin.authUserId, { password: 'hunter2' });

    // The extra field is simply not part of the schema, so it reaches nothing.
    expect(response.status).toBe(201);
    expect(JSON.stringify(response.body)).not.toContain('hunter2');
    const { rows } = await pool.query<{ new_value: unknown }>(
      `select new_value from public.audit_log where action = 'employee.invited'`,
    );
    expect(JSON.stringify(rows[0]!.new_value)).not.toContain('hunter2');
  });

  it('is management alone, because creating staff is choosing what they may do', async () => {
    for (const actor of [officeStaff, technician, accountOwner]) {
      expect((await inviteEmployee(actor.authUserId)).status).toBe(403);
    }
  });

  it('records who was invited, and by whom', async () => {
    await inviteEmployee(ownerAdmin.authUserId);

    const { rows } = await pool.query<{
      action: string;
      actor_employee_id: string;
      new_value: { email: string; role: string };
    }>(`select action, actor_employee_id, new_value from public.audit_log
         where action = 'employee.invited'`);

    expect(rows[0]).toMatchObject({ actor_employee_id: ownerAdmin.employeeId });
    expect(rows[0]!.new_value).toMatchObject({
      email: 'new.tech@example.test',
      role: 'technician',
    });
  });

  it('refuses an address that already belongs to a customer user', async () => {
    await pool.query(`update public.customer_users set email = $2 where id = $1`, [
      accountOwner.customerUserId,
      'shared@example.test',
    ]);

    const response = await inviteEmployee(ownerAdmin.authUserId, { email: 'shared@example.test' });

    // The database trigger forbids one identity holding both kinds of record.
    // Refusing here means the refusal arrives before an e-mail is sent rather
    // than after somebody has been asked to set a password.
    expect(errorCode(response)).toBe('CONFLICT');
    expect(api.identity.invitations).toEqual([]);
  });

  it('answers with the existing record rather than failing on a repeat', async () => {
    const first = expectData<{ employee_id: string }>(await inviteEmployee(ownerAdmin.authUserId));
    const second = expectData<{ employee_id: string; already_existed: boolean }>(
      await inviteEmployee(ownerAdmin.authUserId),
    );

    expect(second.already_existed).toBe(true);
    expect(second.employee_id).toBe(first.employee_id);
  });

  it('refuses an address that is not one', async () => {
    expect(
      errorCode(await inviteEmployee(ownerAdmin.authUserId, { email: 'not-an-address' })),
    ).toBe('VALIDATION_FAILED');
  });
});

describe('inviting a customer-side user', () => {
  it('creates the account and its site access together', async () => {
    const result = expectData<{ customer_user_id: string }>(
      await inviteCustomerUser(officeStaff.authUserId),
    );

    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.customer_user_site_access
        where customer_user_id = $1 and site_id = $2`,
      [result.customer_user_id, siteId],
    );
    expect(rows[0]!.count).toBe('1');
  });

  it('gives an account owner no explicit site rows', async () => {
    // They reach every site of their customer implicitly. Writing rows as well
    // would create a second, divergent answer to the same question.
    const result = expectData<{ customer_user_id: string }>(
      await inviteCustomerUser(officeStaff.authUserId, {
        role: 'primary_account_owner',
        email: 'owner2@example.test',
      }),
    );

    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.customer_user_site_access
        where customer_user_id = $1`,
      [result.customer_user_id],
    );
    expect(rows[0]!.count).toBe('0');
  });

  it('refuses a site belonging to another customer, before any e-mail is sent', async () => {
    const otherCustomer = await createCustomer(pool, 'רשת אחרת');
    const otherSite = await createSite(pool, otherCustomer, 'סניף אחר');

    const response = await inviteCustomerUser(officeStaff.authUserId, {
      site_ids: [siteId, otherSite],
    });

    // Dropping the foreign site quietly would answer "invited" while the
    // person cannot see the branch the office meant. Refused instead, and
    // refused before the invitation goes out, so nobody is asked to set a
    // password for an account that was never created.
    expect(errorCode(response)).toBe('VALIDATION_FAILED');
    expect(api.identity.invitations).toEqual([]);
    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.customer_users where full_name = 'עובד באתר'`,
    );
    expect(rows[0]!.count).toBe('0');
  });

  it('refuses an address that already signs in as another customer user', async () => {
    const otherCustomer = await createCustomer(pool, 'רשת אחרת');
    const otherSite = await createSite(pool, otherCustomer, 'סניף אחר');
    expect(
      (
        await inviteCustomerUser(officeStaff.authUserId, {
          customer_id: otherCustomer,
          site_ids: [otherSite],
        })
      ).status,
    ).toBe(201);

    // The same address, now for the first customer. One identity cannot be a
    // user of two customers, and answering "already existed" with the other
    // customer's record would be worse than a refusal.
    const response = await inviteCustomerUser(officeStaff.authUserId);

    expect(errorCode(response)).toBe('CONFLICT');
    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.customer_users where customer_id = $1`,
      [customerId],
    );
    // The account owner from the fixture, and nobody else.
    expect(rows[0]!.count).toBe('1');
  });

  it('serves management and the office, and nobody on the customer side', async () => {
    expect((await inviteCustomerUser(ownerAdmin.authUserId)).status).toBe(201);
    for (const actor of [technician, accountOwner]) {
      expect((await inviteCustomerUser(actor.authUserId)).status).toBe(403);
    }
  });

  it('refuses an address that already belongs to a member of staff, before sending anything', async () => {
    /*
     * The regression, and the reason it mattered: the duplicate-address check
     * only looked at customer_users, so inviting a customer-side user at an
     * address a member of staff already held sailed past it. The provider was
     * asked first — a real invitation went out to a colleague — and only then
     * did the insert hit the trigger that forbids one identity holding both
     * kinds of record, so the office got a 500 and a Sentry report instead of
     * a refusal, with the e-mail already sent.
     */
    await pool.query(`update auth.users set email = $2 where id = $1`, [
      technician.authUserId,
      'tech@example.test',
    ]);

    const response = await inviteCustomerUser(officeStaff.authUserId, {
      email: 'tech@example.test',
    });

    expect(errorCode(response)).toBe('CONFLICT');
    // The whole point of checking before the provider is asked.
    expect(api.identity.invitations).toEqual([]);

    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.customer_users where full_name = $1`,
      ['עובד באתר'],
    );
    expect(rows[0]!.count).toBe('0');
  });

  it('still lets the same customer user be re-invited, which is not a duplicate', async () => {
    // Only the cross-kind case is refused. A resent invitation to somebody of
    // the same kind answers with the record they already have.
    const first = expectData<{ customer_user_id: string }>(
      await inviteCustomerUser(officeStaff.authUserId),
    );
    const second = expectData<{ customer_user_id: string; already_existed: boolean }>(
      await inviteCustomerUser(officeStaff.authUserId),
    );

    expect(second.already_existed).toBe(true);
    expect(second.customer_user_id).toBe(first.customer_user_id);
  });

  it('refuses a customer that does not exist', async () => {
    const response = await inviteCustomerUser(officeStaff.authUserId, {
      customer_id: '11111111-1111-4111-8111-111111111111',
    });

    expect(errorCode(response)).toBe('NOT_FOUND');
  });
});

describe('sending a reset link', () => {
  it('uses the address on the record, never one the caller supplies', async () => {
    await pool.query(`update auth.users set email = $2 where id = $1`, [
      technician.authUserId,
      'tech@example.test',
    ]);

    const response = await api.post(
      `/employees/${technician.employeeId}/password-reset`,
      { email: 'attacker@example.test' },
      { as: ownerAdmin.authUserId },
    );

    expect(response.status).toBe(200);
    // Accepting an address here would turn a support action into a way to
    // redirect somebody's account recovery to an attacker's inbox.
    expect(api.identity.resets).toEqual([{ email: 'tech@example.test' }]);
  });

  it('reaches a customer user through the office', async () => {
    await pool.query(`update public.customer_users set email = $2 where id = $1`, [
      accountOwner.customerUserId,
      'owner@example.test',
    ]);

    const response = await api.post(
      `/customer-users/${accountOwner.customerUserId}/password-reset`,
      {},
      { as: officeStaff.authUserId },
    );

    expect(response.status).toBe(200);
    expect(api.identity.resets).toEqual([{ email: 'owner@example.test' }]);
  });

  it('is refused to a technician and to a customer', async () => {
    for (const actor of [technician, accountOwner]) {
      const response = await api.post(
        `/employees/${technician.employeeId}/password-reset`,
        {},
        { as: actor.authUserId },
      );
      expect(response.status).toBe(403);
    }
  });

  it('says so plainly when there is no address to send to', async () => {
    await pool.query(`update auth.users set email = null where id = $1`, [technician.authUserId]);

    const response = await api.post(
      `/employees/${technician.employeeId}/password-reset`,
      {},
      { as: ownerAdmin.authUserId },
    );

    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('records that a link was sent, without recording the link', async () => {
    await api.post(
      `/employees/${technician.employeeId}/password-reset`,
      {},
      { as: ownerAdmin.authUserId },
    );

    const { rows } = await pool.query<{ action: string }>(
      `select action from public.audit_log where action = 'identity.password_reset_sent'`,
    );
    expect(rows).toHaveLength(1);
  });

  it('refuses a person who does not exist', async () => {
    const response = await api.post(
      `/employees/11111111-1111-4111-8111-111111111111/password-reset`,
      {},
      { as: ownerAdmin.authUserId },
    );

    expect(errorCode(response)).toBe('NOT_FOUND');
  });
});

describe('a deployment with no identity adapter', () => {
  it('refuses an invitation rather than pretending it sent one', async () => {
    const response = await inviteEmployee(ownerAdmin.authUserId, {}, unconfigured);

    expect(errorCode(response)).toBe('NOT_CONFIGURED');
    expect(response.status).toBe(503);
  });

  it('refuses a reset the same way', async () => {
    const response = await unconfigured.post(
      `/employees/${technician.employeeId}/password-reset`,
      {},
      { as: ownerAdmin.authUserId },
    );

    expect(errorCode(response)).toBe('NOT_CONFIGURED');
  });

  it('creates nothing when it refuses', async () => {
    await inviteEmployee(ownerAdmin.authUserId, {}, unconfigured);

    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.employees where full_name = 'טכנאי חדש'`,
    );
    expect(rows[0]!.count).toBe('0');
  });

  it('still disables an account, because the provider lock is only the backstop', async () => {
    const response = await unconfigured.patch(
      `/customer-users/${accountOwner.customerUserId}`,
      { status: 'disabled' },
      { as: officeStaff.authUserId },
    );

    // The row is the primary control and it is written. A deployment with no
    // provider half simply has no lock to apply, which is not a failure.
    expect(response.status).toBe(200);
    const { rows } = await pool.query<{ status: string }>(
      `select status::text as status from public.customer_users where id = $1`,
      [accountOwner.customerUserId],
    );
    expect(rows[0]!.status).toBe('disabled');
  });

  it('checks the permission before it checks the configuration', async () => {
    // A technician gets a refusal about their role, not a hint about how the
    // deployment is configured.
    const response = await inviteEmployee(technician.authUserId, {}, unconfigured);

    expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
  });
});
