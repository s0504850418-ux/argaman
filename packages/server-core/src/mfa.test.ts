import { describe, expect, it } from 'vitest';

import { asBranded } from '@argaman/shared-types';
import type {
  Actor,
  AuthUserId,
  CustomerId,
  CustomerUserId,
  EmployeeId,
  EmployeeRole,
  MfaState,
} from '@argaman/shared-types';

import type { SqlExecutor } from './database.ts';
import { ApiError } from './errors.ts';
import {
  assertMfaAccess,
  assuranceFromAccessToken,
  bearerTokenOf,
  enforceMfa,
  mfaRequiredRolesFor,
  resolveMfaState,
} from './mfa.ts';
import type { MfaRouteAccess } from './mfa.ts';

/**
 * The second-factor gate's decisions, without a database (Doc 2 §19.2). The
 * same matrix runs end to end against the real router and a real
 * `auth.mfa_factors` in tests/integration/mfa.test.ts.
 */

function employee(role: EmployeeRole): Actor {
  return {
    kind: 'employee',
    authUserId: asBranded<AuthUserId>('00000000-0000-4000-8000-000000000001'),
    employeeId: asBranded<EmployeeId>('00000000-0000-4000-8000-000000000002'),
    role,
    fullName: 'fixture',
    tenantBoundaryOverrideEnabled: false,
  };
}

const customer: Actor = {
  kind: 'customer_user',
  authUserId: asBranded<AuthUserId>('00000000-0000-4000-8000-000000000003'),
  customerUserId: asBranded<CustomerUserId>('00000000-0000-4000-8000-000000000004'),
  customerId: asBranded<CustomerId>('00000000-0000-4000-8000-000000000005'),
  role: 'primary_account_owner',
  fullName: 'fixture',
};

/** A database that answers the factor lookup and counts how often it was asked. */
function factorsDb(enrolled: boolean): SqlExecutor & { calls: number } {
  const db = {
    calls: 0,
    query: <TRow>(text: string) => {
      db.calls += 1;
      expect(text).toContain('auth.mfa_factors');
      // Never the secret.
      expect(text).not.toMatch(/\bsecret\b/);
      return Promise.resolve([{ enrolled }] as unknown as TRow[]);
    },
  };
  return db;
}

function codeOf(work: () => void): string | null {
  try {
    work();
    return null;
  } catch (error) {
    return error instanceof ApiError ? error.code : 'NOT_AN_API_ERROR';
  }
}

const state = (overrides: Partial<MfaState>): MfaState => ({
  applies: true,
  required: false,
  enrolled: false,
  step: 'none',
  ...overrides,
});

describe('the gate, as a decision', () => {
  const ACCESS: (MfaRouteAccess | undefined)[] = [undefined, 'challenge', 'enrolment', 'aal2'];

  it('opens everything at aal2', () => {
    for (const access of ACCESS) {
      for (const step of ['none', 'challenge', 'enrol'] as const) {
        expect(codeOf(() => assertMfaAccess(state({ step }), { assurance: 'aal2', access }))).toBe(
          null,
        );
      }
    }
  });

  it('holds an enrolled owner at aal1 to the factor, except to answer it', () => {
    const enrolled = state({ enrolled: true, step: 'challenge' });
    expect(codeOf(() => assertMfaAccess(enrolled, { assurance: 'aal1' }))).toBe('MFA_REQUIRED');
    expect(
      codeOf(() => assertMfaAccess(enrolled, { assurance: 'aal1', access: 'enrolment' })),
    ).toBe('MFA_REQUIRED');
    expect(codeOf(() => assertMfaAccess(enrolled, { assurance: 'aal1', access: 'aal2' }))).toBe(
      'MFA_REQUIRED',
    );
    expect(
      codeOf(() => assertMfaAccess(enrolled, { assurance: 'aal1', access: 'challenge' })),
    ).toBe(null);
  });

  it('lets a required owner with no factor reach only what enrolment needs', () => {
    const mustEnrol = state({ required: true, enrolled: false, step: 'enrol' });
    expect(codeOf(() => assertMfaAccess(mustEnrol, { assurance: 'aal1' }))).toBe(
      'MFA_ENROLLMENT_REQUIRED',
    );
    expect(codeOf(() => assertMfaAccess(mustEnrol, { assurance: 'aal1', access: 'aal2' }))).toBe(
      'MFA_ENROLLMENT_REQUIRED',
    );
    expect(
      codeOf(() => assertMfaAccess(mustEnrol, { assurance: 'aal1', access: 'enrolment' })),
    ).toBe(null);
    expect(
      codeOf(() => assertMfaAccess(mustEnrol, { assurance: 'aal1', access: 'challenge' })),
    ).toBe(null);
  });

  it('leaves an owner with no factor alone where enrolment is not required, except to manage a factor', () => {
    const free = state({ required: false, enrolled: false, step: 'none' });
    expect(codeOf(() => assertMfaAccess(free, { assurance: 'aal1' }))).toBe(null);
    expect(codeOf(() => assertMfaAccess(free, { assurance: 'aal1', access: 'aal2' }))).toBe(
      'MFA_ENROLLMENT_REQUIRED',
    );
  });

  it('never touches a role it does not apply to', () => {
    const notApplicable = state({ applies: false });
    for (const access of ACCESS) {
      expect(codeOf(() => assertMfaAccess(notApplicable, { assurance: 'aal1', access }))).toBe(
        null,
      );
    }
  });
});

describe('resolving where a caller stands', () => {
  it('asks the database only for management at aal1', async () => {
    for (const role of ['office_staff', 'technician', 'senior_technician'] as const) {
      const db = factorsDb(true);
      const resolved = await resolveMfaState(db, employee(role), {
        assurance: 'aal1',
        requiredRoles: ['owner_admin'],
      });
      expect(resolved).toEqual({ applies: false, required: false, enrolled: null, step: 'none' });
      expect(db.calls).toBe(0);
    }

    const customerDb = factorsDb(true);
    await resolveMfaState(customerDb, customer, { assurance: 'aal1', requiredRoles: [] });
    expect(customerDb.calls).toBe(0);

    const aal2Db = factorsDb(true);
    expect(
      await resolveMfaState(aal2Db, employee('owner_admin'), {
        assurance: 'aal2',
        requiredRoles: ['owner_admin'],
      }),
    ).toEqual({ applies: true, required: true, enrolled: null, step: 'none' });
    expect(aal2Db.calls).toBe(0);
  });

  it('reads the factor once for an owner at aal1 and names the step', async () => {
    const enrolledDb = factorsDb(true);
    expect(
      await resolveMfaState(enrolledDb, employee('owner_admin'), {
        assurance: 'aal1',
        requiredRoles: [],
      }),
    ).toEqual({ applies: true, required: false, enrolled: true, step: 'challenge' });
    expect(enrolledDb.calls).toBe(1);

    expect(
      await resolveMfaState(factorsDb(false), employee('owner_admin'), {
        assurance: 'aal1',
        requiredRoles: ['owner_admin'],
      }),
    ).toEqual({ applies: true, required: true, enrolled: false, step: 'enrol' });

    expect(
      await resolveMfaState(factorsDb(false), employee('owner_admin'), {
        assurance: 'aal1',
        requiredRoles: [],
      }),
    ).toEqual({ applies: true, required: false, enrolled: false, step: 'none' });
  });

  it('fails closed when the pipeline passes no gate at all', async () => {
    // No assurance known is aal1: an enrolled owner is asked for the factor.
    await expect(enforceMfa(factorsDb(true), employee('owner_admin'))).rejects.toMatchObject({
      code: 'MFA_REQUIRED',
      status: 403,
    });
  });
});

describe('the level, read from a verified token', () => {
  const token = (payload: unknown) =>
    `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from(
      JSON.stringify(payload),
    ).toString('base64url')}.signature`;

  it('is aal2 only when the claim says exactly that', () => {
    expect(assuranceFromAccessToken(token({ sub: 'x', aal: 'aal2' }))).toBe('aal2');
    expect(assuranceFromAccessToken(token({ sub: 'x', aal: 'aal1' }))).toBe('aal1');
    expect(assuranceFromAccessToken(token({ sub: 'x' }))).toBe('aal1');
    expect(assuranceFromAccessToken(token({ sub: 'x', aal: 'AAL2' }))).toBe('aal1');
    expect(assuranceFromAccessToken(token({ sub: 'x', aal: ['aal2'] }))).toBe('aal1');
  });

  it('is aal1 for anything unreadable', () => {
    expect(assuranceFromAccessToken('')).toBe('aal1');
    expect(assuranceFromAccessToken('not-a-jwt')).toBe('aal1');
    expect(assuranceFromAccessToken('a.%%%.c')).toBe('aal1');
    expect(assuranceFromAccessToken(`a.${Buffer.from('[1,2').toString('base64url')}.c`)).toBe(
      'aal1',
    );
  });

  it('reads a payload with Hebrew in it, as a real token may carry', () => {
    expect(assuranceFromAccessToken(token({ name: 'בעלים', aal: 'aal2' }))).toBe('aal2');
  });

  it('takes the bearer token from the header, or nothing', () => {
    expect(bearerTokenOf(new Headers({ Authorization: 'Bearer abc' }))).toBe('abc');
    expect(bearerTokenOf(new Headers({ Authorization: 'Bearer   ' }))).toBeNull();
    expect(bearerTokenOf(new Headers({ Authorization: 'Basic abc' }))).toBeNull();
    expect(bearerTokenOf(new Headers())).toBeNull();
  });
});

describe('which roles a deployment requires to enrol', () => {
  it('defaults to management in production and nobody elsewhere', () => {
    expect(mfaRequiredRolesFor({ environment: 'production', configured: undefined })).toEqual({
      roles: ['owner_admin'],
      source: 'default',
      ignored: [],
    });
    for (const environment of ['staging', 'local', 'unknown', undefined]) {
      expect(mfaRequiredRolesFor({ environment, configured: undefined }).roles).toEqual([]);
    }
    // An empty variable is an absent one.
    expect(mfaRequiredRolesFor({ environment: 'production', configured: '  ' }).roles).toEqual([
      'owner_admin',
    ]);
  });

  it('follows the variable when it names the roles, or none', () => {
    expect(mfaRequiredRolesFor({ environment: 'staging', configured: 'owner_admin' })).toEqual({
      roles: ['owner_admin'],
      source: 'configured',
      ignored: [],
    });
    expect(mfaRequiredRolesFor({ environment: 'production', configured: 'none' })).toEqual({
      roles: [],
      source: 'configured',
      ignored: [],
    });
  });

  it('names an entry that is not an MFA role instead of quietly enforcing nothing', () => {
    expect(
      mfaRequiredRolesFor({
        environment: 'production',
        configured: ' owner-admin , office_staff,owner_admin,owner_admin',
      }),
    ).toEqual({
      roles: ['owner_admin'],
      source: 'configured',
      ignored: ['owner-admin', 'office_staff'],
    });
  });
});
