import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { INITIAL_PASSWORD_SHAPE } from '@argaman/server-core';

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
 * client ever sends a password, and this system never keeps one.** An
 * invitation and a reset are both a link the provider sends to the address on
 * the record — except the one owner-approved exception (DECISIONS.md §8 as
 * amended, 2026-09-29): management's initial-password mode, where the server
 * generates the password, answers it exactly once, marks the account
 * `must_change_password`, and stores it nowhere. The suites below hold it to
 * every word of that: the answer-once, the empty invitation log, the exact
 * audit sentence, the redacted idempotency replay, and a scan of the whole
 * database for the password string.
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
  api.identity.creates.length = 0;
  api.identity.passwordsSet.length = 0;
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

  it('refuses the initial-password mode too, creating nothing', async () => {
    const response = await inviteEmployee(
      ownerAdmin.authUserId,
      { email: 'dana@argaman-business.co.il', initial_password: true },
      unconfigured,
    );

    expect(errorCode(response)).toBe('NOT_CONFIGURED');
    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.employees where full_name = 'טכנאי חדש'`,
    );
    expect(rows[0]!.count).toBe('0');
  });
});

// ---------------------------------------------------------------------------
// The initial password (DECISIONS.md §8 as amended, 2026-09-29; round 2b
// item 6)
// ---------------------------------------------------------------------------

/**
 * Every table of the schemas this system writes, scanned for the password
 * string. "Never stored" is a claim about the whole database — the employee
 * row, the audit log and `idempotency_keys` included — so the whole database
 * is what the test reads, not the three places a reviewer thought of.
 */
async function tablesHolding(password: string): Promise<string[]> {
  const tables = await pool.query<{ table_schema: string; table_name: string }>(
    `select table_schema, table_name from information_schema.tables
      where table_schema in ('public', 'auth') and table_type = 'BASE TABLE'`,
  );
  const found: string[] = [];
  for (const table of tables.rows) {
    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count
         from "${table.table_schema}"."${table.table_name}" t
        where t::text like $1`,
      [`%${password}%`],
    );
    if (rows[0]!.count !== '0') found.push(`${table.table_schema}.${table.table_name}`);
  }
  return found;
}

const USERNAME = 'dana@argaman-business.co.il';

const inviteWithPassword = (
  as: string,
  body: Record<string, unknown> = {},
  options: { idempotencyKey?: string } = {},
) =>
  api.post(
    '/employees/invite',
    {
      email: USERNAME,
      full_name: 'טכנאית חדשה',
      role: 'technician',
      initial_password: true,
      ...body,
    },
    { as, ...options },
  );

interface IssuedAnswer {
  employee_id: string;
  invited: boolean;
  already_existed: boolean;
  must_change_password: boolean;
  initial_password?: string;
}

describe('creating an employee with an initial password', () => {
  it('creates the account with a server-generated password, shown once, and sends nothing', async () => {
    const response = await inviteWithPassword(ownerAdmin.authUserId);
    expect(response.status).toBe(201);
    const result = expectData<IssuedAnswer>(response);

    // The server invented the password; it has the published readable shape.
    expect(result.initial_password).toMatch(INITIAL_PASSWORD_SHAPE);
    expect(result.must_change_password).toBe(true);
    expect(result.invited).toBe(false);

    // No invitation e-mail — the address is an identifier, not a mailbox.
    expect(api.identity.invitations).toEqual([]);
    // The provider received the account with exactly the password answered.
    expect(api.identity.creates).toEqual([
      { email: USERNAME, fullName: 'טכנאית חדשה', password: result.initial_password },
    ]);

    const { rows } = await pool.query<{ must_change_password: boolean; role: string }>(
      `select must_change_password, role::text as role from public.employees where id = $1`,
      [result.employee_id],
    );
    expect(rows[0]).toEqual({ must_change_password: true, role: 'technician' });
  });

  it('is management alone, like the invitation it replaces', async () => {
    for (const actor of [officeStaff, technician, accountOwner]) {
      expect((await inviteWithPassword(actor.authUserId)).status).toBe(403);
    }
    expect(api.identity.creates).toEqual([]);
  });

  it('audits the exact sentence naming who created it, and never the password', async () => {
    const namedOwner = await createEmployee(pool, 'owner_admin', { fullName: 'דנה ראש הצוות' });
    const result = expectData<IssuedAnswer>(await inviteWithPassword(namedOwner.authUserId));

    const { rows } = await pool.query<{
      actor_employee_id: string;
      new_value: { note?: string };
    }>(
      `select actor_employee_id, new_value from public.audit_log
        where action = 'identity.initial_password_created'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actor_employee_id).toBe(namedOwner.employeeId);
    // The sentence DECISIONS.md §8 dictates, word for word.
    expect(rows[0]!.new_value.note).toBe('נוצר עם סיסמה ראשונית על ידי דנה ראש הצוות');
    expect(JSON.stringify(rows[0]!.new_value)).not.toContain(result.initial_password!);
  });

  it('stores the password nowhere in the database, idempotency store included', async () => {
    const result = expectData<IssuedAnswer>(await inviteWithPassword(ownerAdmin.authUserId));

    // The account exists, the request's idempotency row exists, the audit row
    // exists — and none of them, nor any other row anywhere, holds the string.
    expect(await tablesHolding(result.initial_password!)).toEqual([]);
  });

  it('replays a retried request with the confirmation and without the password', async () => {
    // The stored key is a uuid, like every Idempotency-Key the clients send.
    const key = '7f9c1c66-30f5-4b1e-9a49-0d6ad61a2b01';
    const first = await inviteWithPassword(ownerAdmin.authUserId, {}, { idempotencyKey: key });
    const second = await inviteWithPassword(ownerAdmin.authUserId, {}, { idempotencyKey: key });

    const firstData = expectData<IssuedAnswer>(first);
    const secondData = expectData<IssuedAnswer>(second);

    expect(second.status).toBe(201);
    expect(secondData.employee_id).toBe(firstData.employee_id);
    expect(secondData.must_change_password).toBe(true);
    // The replay answer shape, as documented in API_CONTRACTS.md: the same
    // body minus `initial_password`, flagged as a replay. The password exists
    // in no store to replay from.
    expect(secondData.initial_password).toBeUndefined();
    expect((second.body as { meta: { replayed?: boolean } }).meta.replayed).toBe(true);

    // Nothing ran twice: one account, one password handed to the provider.
    expect(api.identity.creates).toHaveLength(1);
    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.employees where full_name = 'טכנאית חדשה'`,
    );
    expect(rows[0]!.count).toBe('1');
  });

  it('answers a repeated address with the record and no fresh password', async () => {
    const first = expectData<IssuedAnswer>(await inviteWithPassword(ownerAdmin.authUserId));
    const second = await inviteWithPassword(ownerAdmin.authUserId);

    expect(second.status).toBe(200);
    const result = expectData<IssuedAnswer>(second);
    expect(result.already_existed).toBe(true);
    expect(result.employee_id).toBe(first.employee_id);
    // "Already existed" reports what exists; it issues nothing.
    expect(result.initial_password).toBeUndefined();
    expect(api.identity.creates).toHaveLength(1);
    expect(api.identity.passwordsSet).toEqual([]);
  });
});

describe('resetting an employee with an initial password', () => {
  const resetWithPassword = (
    as: string,
    employeeId: string,
    options: { idempotencyKey?: string } = {},
  ) =>
    api.post(
      `/employees/${employeeId}/password-reset`,
      { mode: 'initial_password' },
      { as, ...options },
    );

  it('sets a generated password at the provider and answers it once, sending no link', async () => {
    const response = await resetWithPassword(ownerAdmin.authUserId, technician.employeeId);
    expect(response.status).toBe(200);
    const result = expectData<{
      employee_id: string;
      initial_password?: string;
      must_change_password: boolean;
    }>(response);

    expect(result.employee_id).toBe(technician.employeeId);
    expect(result.initial_password).toMatch(INITIAL_PASSWORD_SHAPE);
    expect(result.must_change_password).toBe(true);

    // The provider was handed exactly the answered password, for exactly the
    // right identity — and no reset link went anywhere.
    expect(api.identity.passwordsSet).toEqual([
      { authUserId: technician.authUserId, password: result.initial_password },
    ]);
    expect(api.identity.resets).toEqual([]);

    const { rows } = await pool.query<{ must_change_password: boolean }>(
      `select must_change_password from public.employees where id = $1`,
      [technician.employeeId],
    );
    expect(rows[0]!.must_change_password).toBe(true);
  });

  it('is refused to the office and to everyone else below management', async () => {
    for (const actor of [officeStaff, technician, accountOwner]) {
      const response = await resetWithPassword(actor.authUserId, technician.employeeId);
      expect(response.status).toBe(403);
      expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
    }
    expect(api.identity.passwordsSet).toEqual([]);
  });

  it('audits the exact sentence naming who reset it, and never the password', async () => {
    const namedOwner = await createEmployee(pool, 'owner_admin', { fullName: 'דנה ראש הצוות' });
    const result = expectData<{ initial_password?: string }>(
      await resetWithPassword(namedOwner.authUserId, technician.employeeId),
    );

    const { rows } = await pool.query<{ entity_id: string; new_value: { note?: string } }>(
      `select entity_id, new_value from public.audit_log
        where action = 'identity.initial_password_reset'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.entity_id).toBe(technician.employeeId);
    expect(rows[0]!.new_value.note).toBe('סיסמה אופסה על ידי דנה ראש הצוות');
    expect(JSON.stringify(rows[0]!.new_value)).not.toContain(result.initial_password!);
  });

  it('stores the password nowhere in the database, idempotency store included', async () => {
    const result = expectData<{ initial_password?: string }>(
      await resetWithPassword(ownerAdmin.authUserId, technician.employeeId),
    );

    expect(await tablesHolding(result.initial_password!)).toEqual([]);
  });

  it('replays a retried request without the password, and runs nothing twice', async () => {
    // The stored key is a uuid, like every Idempotency-Key the clients send.
    const key = '7f9c1c66-30f5-4b1e-9a49-0d6ad61a2b02';
    const first = await resetWithPassword(ownerAdmin.authUserId, technician.employeeId, {
      idempotencyKey: key,
    });
    const second = await resetWithPassword(ownerAdmin.authUserId, technician.employeeId, {
      idempotencyKey: key,
    });

    expect(expectData<{ initial_password?: string }>(first).initial_password).toMatch(
      INITIAL_PASSWORD_SHAPE,
    );
    const replay = expectData<{ initial_password?: string; must_change_password: boolean }>(second);
    expect(replay.initial_password).toBeUndefined();
    expect(replay.must_change_password).toBe(true);
    expect((second.body as { meta: { replayed?: boolean } }).meta.replayed).toBe(true);
    expect(api.identity.passwordsSet).toHaveLength(1);
  });

  it('leaves the ordinary link-based reset exactly as it was', async () => {
    await pool.query(`update auth.users set email = $2 where id = $1`, [
      technician.authUserId,
      'tech@example.test',
    ]);

    const response = await api.post(
      `/employees/${technician.employeeId}/password-reset`,
      {},
      { as: ownerAdmin.authUserId },
    );

    expect(expectData<{ sent: boolean }>(response).sent).toBe(true);
    expect(api.identity.resets).toEqual([{ email: 'tech@example.test' }]);
    expect(api.identity.passwordsSet).toEqual([]);
    // A link does not force a change: the person chooses through the link.
    const { rows } = await pool.query<{ must_change_password: boolean }>(
      `select must_change_password from public.employees where id = $1`,
      [technician.employeeId],
    );
    expect(rows[0]!.must_change_password).toBe(false);
  });

  it('refuses a person who does not exist', async () => {
    const response = await resetWithPassword(
      ownerAdmin.authUserId,
      '11111111-1111-4111-8111-111111111111',
    );
    expect(errorCode(response)).toBe('NOT_FOUND');
  });
});

describe('the forced password change', () => {
  it('GET /me carries the flag, false until management raises it', async () => {
    const before = expectData<{ must_change_password: boolean }>(
      await api.get('/me', { as: technician.authUserId }),
    );
    expect(before.must_change_password).toBe(false);

    await pool.query(`update public.employees set must_change_password = true where id = $1`, [
      technician.employeeId,
    ]);

    const after = expectData<{ must_change_password: boolean }>(
      await api.get('/me', { as: technician.authUserId }),
    );
    expect(after.must_change_password).toBe(true);
  });

  it('PATCH /me/preferences with password_was_changed clears it, on one’s own row alone', async () => {
    await pool.query(`update public.employees set must_change_password = true where id = $1`, [
      technician.employeeId,
    ]);

    const response = await api.patch(
      '/me/preferences',
      { password_was_changed: true },
      { as: technician.authUserId },
    );

    expect(response.status).toBe(200);
    const result = expectData<{ must_change_password: boolean; show_demo_data: boolean }>(response);
    expect(result.must_change_password).toBe(false);
    // The other preference is untouched by the clear.
    expect(result.show_demo_data).toBe(true);

    const { rows } = await pool.query<{ must_change_password: boolean }>(
      `select must_change_password from public.employees where id = $1`,
      [technician.employeeId],
    );
    expect(rows[0]!.must_change_password).toBe(false);

    const me = expectData<{ must_change_password: boolean }>(
      await api.get('/me', { as: technician.authUserId }),
    );
    expect(me.must_change_password).toBe(false);
  });

  it('is a staff mechanism: a customer is refused', async () => {
    const response = await api.patch(
      '/me/preferences',
      { password_was_changed: true },
      { as: accountOwner.authUserId },
    );
    expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
  });

  it('can never raise the flag, and an empty request asks for nothing', async () => {
    expect(
      errorCode(
        await api.patch(
          '/me/preferences',
          { password_was_changed: false },
          { as: technician.authUserId },
        ),
      ),
    ).toBe('VALIDATION_FAILED');
    expect(errorCode(await api.patch('/me/preferences', {}, { as: technician.authUserId }))).toBe(
      'VALIDATION_FAILED',
    );
  });

  it('keeps the demo-data switch working on its own', async () => {
    const result = expectData<{ show_demo_data: boolean; must_change_password: boolean }>(
      await api.patch('/me/preferences', { show_demo_data: false }, { as: ownerAdmin.authUserId }),
    );
    expect(result.show_demo_data).toBe(false);
    expect(result.must_change_password).toBe(false);
  });
});
