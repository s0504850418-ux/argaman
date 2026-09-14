import { describe, expect, it } from 'vitest';

import { ApiClientError } from '@argaman/api-client';
import type { CurrentActor } from '@argaman/api-client';
import type { CustomerUserRole, EmployeeRole } from '@argaman/shared-types';

import {
  actorFromBootstrap,
  bootstrapMatches,
  classifyMeFailure,
  createBootstrapStore,
  fieldBootstrapFor,
  resolveIdentity,
} from './bootstrap.ts';
import type { FieldBootstrap } from './bootstrap.ts';
import { createMemoryStore } from './chunked-storage.ts';

/**
 * What a phone may conclude about who is holding it.
 *
 * The provider carries out these conclusions; this file is where each one is
 * pinned down. The cases follow the product decision of 2026-09-14
 * (DECISIONS.md section 22): sign in once online, never be asked again while
 * the session holds, open the field surface offline from a record bound to
 * the same auth user — and never let that record stand in for the server when
 * the server actually answered.
 */

const NOW = new Date('2026-09-14T08:00:00Z');
const USER_A = 'auth-user-a';
const USER_B = 'auth-user-b';

function employee(role: EmployeeRole, id = `employee-${role}`): CurrentActor {
  return {
    actor_type: 'employee',
    id,
    full_name: 'עובד',
    all_sites: role !== 'technician',
    site_ids: [],
    role,
    customer_id: null,
    customer_name: null,
  };
}

function customer(role: CustomerUserRole): CurrentActor {
  return {
    actor_type: 'customer_user',
    id: `customer-${role}`,
    full_name: 'לקוח',
    all_sites: false,
    site_ids: ['site-1'],
    role,
    customer_id: 'customer-1',
    customer_name: 'מסעדה',
  };
}

function cachedFor(role: 'technician' | 'senior_technician', authUserId = USER_A): FieldBootstrap {
  return {
    version: 1,
    auth_user_id: authUserId,
    employee_id: `employee-${role}`,
    full_name: 'עובד',
    role,
    confirmed_at: '2026-09-13T18:00:00Z',
  };
}

const OFFLINE = new ApiClientError('NETWORK_ERROR', 'אין חיבור');

describe('the record kept after an online sign-in', () => {
  it('is kept for a technician and a senior technician, bound to the auth user', () => {
    for (const role of ['technician', 'senior_technician'] as const) {
      const record = fieldBootstrapFor(USER_A, employee(role), NOW);
      expect(record).toEqual({
        version: 1,
        auth_user_id: USER_A,
        employee_id: `employee-${role}`,
        full_name: 'עובד',
        role,
        confirmed_at: NOW.toISOString(),
      });
    }
  });

  it('is never kept for the office, the owner or a customer role', () => {
    expect(fieldBootstrapFor(USER_A, employee('owner_admin'), NOW)).toBeNull();
    expect(fieldBootstrapFor(USER_A, employee('office_staff'), NOW)).toBeNull();
    expect(fieldBootstrapFor(USER_A, customer('primary_account_owner'), NOW)).toBeNull();
    expect(fieldBootstrapFor(USER_A, customer('site_employee'), NOW)).toBeNull();
  });

  it('reconstructs a field identity with no tenant scope of its own', () => {
    const actor = actorFromBootstrap(cachedFor('senior_technician'));
    expect(actor).toMatchObject({
      actor_type: 'employee',
      id: 'employee-senior_technician',
      role: 'senior_technician',
      all_sites: false,
      site_ids: [],
    });
  });
});

describe('a cold relaunch with no network', () => {
  it('opens the field surface for the technician this phone was signed in as', () => {
    const outcome = resolveIdentity({
      authUserId: USER_A,
      cached: cachedFor('technician'),
      me: { ok: false, failure: 'offline' },
      now: NOW,
    });

    expect(outcome.kind).toBe('cached');
    if (outcome.kind === 'cached') expect(outcome.actor.role).toBe('technician');
  });

  it('does the same for a senior technician', () => {
    const outcome = resolveIdentity({
      authUserId: USER_A,
      cached: cachedFor('senior_technician'),
      me: { ok: false, failure: 'offline' },
      now: NOW,
    });

    expect(outcome.kind).toBe('cached');
    if (outcome.kind === 'cached') expect(outcome.actor.role).toBe('senior_technician');
  });

  it('opens nothing when the phone was never signed in as a field role', () => {
    // The office, the owner and the customers never get a record, so for them
    // an offline launch is simply an unresolved identity.
    const outcome = resolveIdentity({
      authUserId: USER_A,
      cached: null,
      me: { ok: false, failure: 'offline' },
      now: NOW,
    });

    expect(outcome).toEqual({
      kind: 'unresolved',
      reason: 'offline_without_bootstrap',
      error: null,
      clearBootstrap: false,
    });
  });

  it('refuses a record that belongs to a different auth user, and discards it', () => {
    const outcome = resolveIdentity({
      authUserId: USER_B,
      cached: cachedFor('technician', USER_A),
      me: { ok: false, failure: 'offline' },
      now: NOW,
    });

    expect(outcome).toEqual({
      kind: 'unresolved',
      reason: 'user_mismatch',
      error: null,
      clearBootstrap: true,
    });
  });

  it('refuses a record whose role is not a field role, however it got there', () => {
    const tampered = {
      ...cachedFor('technician'),
      role: 'owner_admin',
    } as unknown as FieldBootstrap;
    expect(bootstrapMatches(tampered, USER_A)).toBe(false);

    const outcome = resolveIdentity({
      authUserId: USER_A,
      cached: tampered,
      me: { ok: false, failure: 'offline' },
      now: NOW,
    });
    expect(outcome.kind).toBe('unresolved');
  });
});

describe('what a failed GET /me means', () => {
  it('treats only a network failure as offline', () => {
    expect(classifyMeFailure(OFFLINE)).toBe('offline');
  });

  it('treats a dead session, a disabled account and a refusal as revoked', () => {
    expect(classifyMeFailure(new ApiClientError('UNAUTHENTICATED', 'x', { status: 401 }))).toBe(
      'revoked',
    );
    expect(classifyMeFailure(new ApiClientError('ACCOUNT_DISABLED', 'x', { status: 403 }))).toBe(
      'revoked',
    );
    expect(classifyMeFailure(new ApiClientError('ROLE_NOT_PERMITTED', 'x', { status: 403 }))).toBe(
      'revoked',
    );
    expect(classifyMeFailure(new ApiClientError('NOT_FOUND', 'x', { status: 404 }))).toBe(
      'revoked',
    );
  });

  it('treats a server fault as neither offline nor revoked', () => {
    expect(classifyMeFailure(new ApiClientError('INTERNAL_ERROR', 'x', { status: 500 }))).toBe(
      'error',
    );
    expect(classifyMeFailure(new ApiClientError('MALFORMED_RESPONSE', 'x'))).toBe('error');
    expect(classifyMeFailure(new Error('boom'))).toBe('error');
  });

  it('never lets a session or permission failure fall back to the cached record', () => {
    const outcome = resolveIdentity({
      authUserId: USER_A,
      cached: cachedFor('technician'),
      me: { ok: false, failure: 'revoked' },
      now: NOW,
    });

    expect(outcome).toEqual({ kind: 'sign_out', reason: 'revoked' });
  });

  it('never lets a server fault fall back to the cached record either', () => {
    const fault = new ApiClientError('INTERNAL_ERROR', 'x', { status: 500 });
    const outcome = resolveIdentity({
      authUserId: USER_A,
      cached: cachedFor('technician'),
      me: { ok: false, failure: 'error', error: fault },
      now: NOW,
    });

    expect(outcome).toEqual({
      kind: 'unresolved',
      reason: 'error',
      error: fault,
      clearBootstrap: false,
    });
  });
});

describe('when the server answers', () => {
  it('keeps a fresh record for a field role and uses the server actor', () => {
    const outcome = resolveIdentity({
      authUserId: USER_A,
      cached: cachedFor('technician'),
      me: { ok: true, actor: employee('technician') },
      now: NOW,
    });

    expect(outcome.kind).toBe('online');
    if (outcome.kind === 'online') {
      expect(outcome.actor).toEqual(employee('technician'));
      expect(outcome.bootstrap?.confirmed_at).toBe(NOW.toISOString());
    }
  });

  it('clears the record for anyone who is not a field role', () => {
    for (const actor of [
      employee('owner_admin'),
      employee('office_staff'),
      customer('site_employee'),
    ]) {
      const outcome = resolveIdentity({
        authUserId: USER_A,
        cached: null,
        me: { ok: true, actor },
        now: NOW,
      });
      expect(outcome).toEqual({ kind: 'online', actor, bootstrap: null });
    }
  });

  it('signs out a phone whose technician is no longer a field role', () => {
    const outcome = resolveIdentity({
      authUserId: USER_A,
      cached: cachedFor('technician'),
      me: { ok: true, actor: employee('office_staff', 'employee-technician') },
      now: NOW,
    });

    expect(outcome).toEqual({ kind: 'sign_out', reason: 'role_changed' });
  });

  it("replaces a record left by a different user with the new user's own", () => {
    // A second technician signs in on the same phone: the record follows the
    // session, and the previous one is overwritten rather than trusted.
    const outcome = resolveIdentity({
      authUserId: USER_B,
      cached: cachedFor('technician', USER_A),
      me: { ok: true, actor: employee('senior_technician', 'employee-b') },
      now: NOW,
    });

    expect(outcome.kind).toBe('online');
    if (outcome.kind === 'online') {
      expect(outcome.bootstrap).toMatchObject({ auth_user_id: USER_B, employee_id: 'employee-b' });
    }
  });
});

describe('the record in the secure store', () => {
  it('round-trips, and is gone after a clear', async () => {
    const store = createBootstrapStore(createMemoryStore());
    await store.write(cachedFor('technician'));

    expect(await store.read()).toEqual(cachedFor('technician'));

    await store.clear();
    expect(await store.read()).toBeNull();
  });

  it('treats a corrupt or foreign record as absent, and removes it', async () => {
    const memory = createMemoryStore();
    const store = createBootstrapStore(memory, 'k');

    await memory.setItem('k', '{not json');
    expect(await store.read()).toBeNull();
    expect(await memory.getItem('k')).toBeNull();

    await memory.setItem('k', JSON.stringify({ ...cachedFor('technician'), role: 'owner_admin' }));
    expect(await store.read()).toBeNull();
    expect(await memory.getItem('k')).toBeNull();

    await memory.setItem('k', JSON.stringify({ ...cachedFor('technician'), version: 0 }));
    expect(await store.read()).toBeNull();
  });
});
