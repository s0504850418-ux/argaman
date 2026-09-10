import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createPool } from '../helpers/database.ts';
import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { canReadAny } from '../helpers/rls.ts';
import {
  createCustomer,
  createCustomerUser,
  createEmployee,
  createSite,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * The push device registry.
 *
 * The foundation the readiness audit found missing: push was a delivery
 * channel with nowhere to record which devices anybody could be reached on, so
 * it could not have sent a message even with a provider credential.
 *
 * Everything below tests one of three properties:
 *
 *   * **The owner is whoever is calling.** No request names an actor, and
 *     every query is scoped to the caller in its WHERE clause.
 *   * **A token is one installation.** Re-registering a token that belonged to
 *     somebody else moves it, which is what stops a handset that changed hands
 *     delivering the last person's notifications.
 *   * **Revocation is real.** Signing out revokes; disabling an account
 *     revokes everything it holds; a revoked row is kept rather than deleted.
 */

interface DeviceShape {
  id: string;
  platform: string;
  device_name: string | null;
  last_seen_at: string;
}

let pool: Pool;
let api: TestApi;

let technician: { employeeId: string; authUserId: string };
let otherTechnician: { employeeId: string; authUserId: string };
let ownerAdmin: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);

  ownerAdmin = await createEmployee(pool, 'owner_admin');
  technician = await createEmployee(pool, 'technician');
  otherTechnician = await createEmployee(pool, 'technician');

  const customerId = await createCustomer(pool, 'מאפייה');
  const siteId = await createSite(pool, customerId, 'סניף');
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner', {
    siteIds: [siteId],
  });
});

const register = (as: string, token: string, body: Record<string, unknown> = {}) =>
  api.post('/device-tokens', { token, platform: 'android', device_name: 'Pixel', ...body }, { as });

async function activeTokensFor(kind: 'employee' | 'customer_user', id: string): Promise<string[]> {
  const column = kind === 'employee' ? 'owner_employee_id' : 'owner_customer_user_id';
  const { rows } = await pool.query<{ token: string }>(
    `select token from public.device_tokens where ${column} = $1 and revoked_at is null`,
    [id],
  );
  return rows.map((row) => row.token);
}

describe('registering', () => {
  it('records the caller device, whatever their role', async () => {
    for (const actor of [ownerAdmin, technician]) {
      expect((await register(actor.authUserId, `token-${actor.employeeId}`)).status).toBe(201);
    }
    expect((await register(accountOwner.authUserId, 'token-customer')).status).toBe(201);
  });

  it('is an upsert, so an app registering on every launch creates one row', async () => {
    await register(technician.authUserId, 'stable-token');
    await register(technician.authUserId, 'stable-token');
    await register(technician.authUserId, 'stable-token', { app_version: '1.4.0' });

    const devices = expectData<{ items: DeviceShape[] }>(
      await api.get('/device-tokens', { as: technician.authUserId }),
    );
    expect(devices.items).toHaveLength(1);
  });

  it('supports several devices for one person', async () => {
    await register(technician.authUserId, 'phone-token');
    await register(technician.authUserId, 'tablet-token', { platform: 'ios' });

    const devices = expectData<{ items: DeviceShape[] }>(
      await api.get('/device-tokens', { as: technician.authUserId }),
    );
    expect(devices.items).toHaveLength(2);
  });

  it('moves a token that changes hands rather than duplicating it', async () => {
    await register(technician.authUserId, 'shared-handset');
    await register(otherTechnician.authUserId, 'shared-handset');

    expect(await activeTokensFor('employee', technician.employeeId)).toEqual([]);
    expect(await activeTokensFor('employee', otherTechnician.employeeId)).toEqual([
      'shared-handset',
    ]);
  });

  it('records a device changing hands in the audit log', async () => {
    await register(technician.authUserId, 'shared-handset');
    await register(otherTechnician.authUserId, 'shared-handset');

    const { rows } = await pool.query<{
      action: string;
      previous_value: { owner_id: string } | null;
      new_value: { owner_id: string };
    }>(
      `select action, previous_value, new_value
         from public.audit_log where action = 'device_token.registered'`,
    );
    // Only the reassignment. An app registering its own token every launch is
    // not an event anybody needs to find later.
    expect(rows).toHaveLength(1);
    // And both ends of it: whose pocket the handset was in, and whose it is
    // now. The question the entry exists to answer needs both.
    expect(rows[0]!.previous_value?.owner_id).toBe(technician.employeeId);
    expect(rows[0]!.new_value.owner_id).toBe(otherTechnician.employeeId);
  });

  it('refuses a token too short to be one', async () => {
    expect(errorCode(await register(technician.authUserId, 'abc'))).toBe('VALIDATION_FAILED');
  });

  it('refuses an unauthenticated caller', async () => {
    const response = await api.post(
      '/device-tokens',
      { token: 'some-token-value', platform: 'ios' },
      { as: null },
    );
    expect(errorCode(response)).toBe('UNAUTHENTICATED');
  });
});

describe('reading', () => {
  it('shows the caller their own devices and nobody else', async () => {
    await register(technician.authUserId, 'mine-token');
    await register(otherTechnician.authUserId, 'theirs-token');

    const devices = expectData<{ items: DeviceShape[] }>(
      await api.get('/device-tokens', { as: technician.authUserId }),
    );

    expect(devices.items).toHaveLength(1);
    expect(devices.items[0]!.device_name).toBe('Pixel');
  });

  it('never returns the token itself', async () => {
    await register(technician.authUserId, 'secret-bearer-value');

    const response = await api.get('/device-tokens', { as: technician.authUserId });

    // A bearer value for the push provider. A list that echoed one back would
    // turn "show me my devices" into a way to harvest them.
    expect(JSON.stringify(response.body)).not.toContain('secret-bearer-value');
  });
});

describe('revoking', () => {
  it('revokes the caller own token', async () => {
    await register(technician.authUserId, 'going-away');

    const response = await api.post(
      '/device-tokens/revoke',
      { token: 'going-away' },
      { as: technician.authUserId },
    );

    expect(response.status).toBe(200);
    expect(await activeTokensFor('employee', technician.employeeId)).toEqual([]);
  });

  it('keeps the row, so when a device stopped receiving stays answerable', async () => {
    await register(technician.authUserId, 'going-away');
    await api.post('/device-tokens/revoke', { token: 'going-away' }, { as: technician.authUserId });

    const { rows } = await pool.query<{ revoked_at: Date | null }>(
      `select revoked_at from public.device_tokens where token = $1`,
      ['going-away'],
    );
    expect(rows[0]!.revoked_at).not.toBeNull();
  });

  it('cannot revoke somebody else device, and cannot tell that it exists', async () => {
    await register(otherTechnician.authUserId, 'not-yours');

    const response = await api.post(
      '/device-tokens/revoke',
      { token: 'not-yours' },
      { as: technician.authUserId },
    );

    // Not found rather than forbidden: somebody else's token and a token that
    // never existed must be indistinguishable, or this becomes a way to ask
    // whether a given token is registered.
    expect(errorCode(response)).toBe('NOT_FOUND');
    expect(await activeTokensFor('employee', otherTechnician.employeeId)).toEqual(['not-yours']);
  });

  it('lets a re-registration bring a revoked device back', async () => {
    await register(technician.authUserId, 'returning');
    await api.post('/device-tokens/revoke', { token: 'returning' }, { as: technician.authUserId });

    await register(technician.authUserId, 'returning');

    expect(await activeTokensFor('employee', technician.employeeId)).toEqual(['returning']);
  });
});

describe('a disabled account keeps no devices', () => {
  it('revokes every device of an employee who is disabled', async () => {
    await register(technician.authUserId, 'first-token');
    await register(technician.authUserId, 'second-token');

    await api.patch(
      `/employees/${technician.employeeId}`,
      { status: 'disabled' },
      { as: ownerAdmin.authUserId },
    );

    // Every other door is already shut on the next request. Push is the one
    // that is not, because a queued message arrives on a lock screen whether
    // or not the account behind it still works.
    expect(await activeTokensFor('employee', technician.employeeId)).toEqual([]);
  });

  it('revokes every device of a customer user who is disabled', async () => {
    await register(accountOwner.authUserId, 'customer-phone');

    await api.patch(
      `/customer-users/${accountOwner.customerUserId}`,
      { status: 'disabled' },
      { as: ownerAdmin.authUserId },
    );

    expect(await activeTokensFor('customer_user', accountOwner.customerUserId)).toEqual([]);
  });

  it('leaves everybody else devices alone', async () => {
    await register(technician.authUserId, 'mine-token');
    await register(otherTechnician.authUserId, 'theirs-token');

    await api.patch(
      `/employees/${technician.employeeId}`,
      { status: 'disabled' },
      { as: ownerAdmin.authUserId },
    );

    expect(await activeTokensFor('employee', otherTechnician.employeeId)).toEqual(['theirs-token']);
  });

  it('refuses the disabled account its own registry on the next request', async () => {
    await register(technician.authUserId, 'first-token');
    await api.patch(
      `/employees/${technician.employeeId}`,
      { status: 'disabled' },
      { as: ownerAdmin.authUserId },
    );

    const response = await api.get('/device-tokens', { as: technician.authUserId });

    expect(errorCode(response)).toBe('ACCOUNT_DISABLED');
  });
});

describe('the registry is server-owned', () => {
  it('is unreadable directly, even by the owner of the row', async () => {
    await register(technician.authUserId, 'mine-token');

    // RLS is on, there is no policy at all, and no grant to `authenticated`.
    // The API answers for a person after checking who is asking; nobody reads
    // this table through the client.
    for (const authUserId of [technician.authUserId, ownerAdmin.authUserId, null]) {
      expect(await canReadAny(pool, authUserId, 'device_tokens')).toBe(false);
    }
  });
});
