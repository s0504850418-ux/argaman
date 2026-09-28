import { describe, expect, it } from 'vitest';

import { allRoutes } from './routes/index.ts';
import { RATE_LIMIT_POLICIES, policyFor, subjectOf, windowStart } from './rate-limit.ts';
import type { RequestContext } from '@argaman/shared-types';

/**
 * The parts of throttling that are decisions rather than plumbing.
 *
 * The counting itself needs a database and is proven in the integration suite.
 * What is worth holding here is that every limit names a route that exists, and
 * that windows and subjects are computed the way two Edge Function instances
 * running at once need them to be — because getting either wrong produces a
 * limit that looks enforced and is not.
 */

describe('the policy table', () => {
  it('names only routes that exist', () => {
    const known = new Set(allRoutes.map((route) => `${route.method} ${route.pattern}`));
    const unknown = Object.keys(RATE_LIMIT_POLICIES).filter((key) => !known.has(key));

    // A limit on a pattern nobody serves is a limit that silently does
    // nothing — including after a route is renamed.
    expect(unknown).toEqual([]);
  });

  it('covers the endpoints the checklist singles out', () => {
    // PRE_IMPLEMENTATION_CHECKLIST.md §8 names ticket creation and SOS
    // creation explicitly. Everything else in the table is a judgement; these
    // two are a requirement.
    expect(policyFor('POST', '/tickets')).not.toBeNull();
    expect(policyFor('POST', '/sos')).not.toBeNull();
  });

  it('leaves ordinary reads alone', () => {
    // Every limited request costs a write. Putting one in front of the
    // customer app's balance screen, which legitimately asks about several
    // sites at once, would be paying for a limit nobody needed.
    expect(policyFor('GET', '/visits')).toBeNull();
    expect(policyFor('GET', '/tickets')).toBeNull();
    expect(policyFor('GET', '/me')).toBeNull();
  });

  it('limits both steps of the lead import, like the other imports', () => {
    const preview = policyFor('POST', '/lead-imports');
    const confirm = policyFor('POST', '/lead-imports/:id/confirm');
    expect(preview).not.toBeNull();
    expect(confirm).not.toBeNull();
    expect(confirm?.bucket).toBe(preview?.bucket);
  });

  it('limits every step of the expense import that reads or writes the workbook', () => {
    // Release gates, item 22: the preview and the confirmation read the whole
    // file again and the confirmation writes every row; both were unlimited.
    for (const step of ['', '/:id/parse', '/:id/preview', '/:id/confirm']) {
      expect(policyFor('POST', `/expenses/import${step}`), step || 'upload').not.toBeNull();
    }
    const preview = policyFor('POST', '/expenses/import/:id/preview');
    const confirm = policyFor('POST', '/expenses/import/:id/confirm');
    expect(confirm?.bucket).toBe(preview?.bucket);
    // A person who used the preview allowance can still confirm.
    expect(confirm!.limit).toBeGreaterThan(preview!.limit);
  });

  it('limits the one read that is expensive to serve', () => {
    expect(policyFor('GET', '/search')).not.toBeNull();
  });

  it('sets every limit above what the work looks like', () => {
    for (const [key, policy] of Object.entries(RATE_LIMIT_POLICIES)) {
      // A limit a busy office trips on an ordinary morning is a limit that
      // gets turned off within a week.
      expect(policy.limit, `${key} allows too little`).toBeGreaterThanOrEqual(6);
      expect(policy.windowSeconds, `${key} has no window`).toBeGreaterThan(0);
    }
  });

  it('does not answer an inherited property with a policy', () => {
    // The key is built from a request. A plain object would answer
    // `constructor` with a function, and the router would call it.
    expect(policyFor('POST', 'constructor')).toBeNull();
    expect(policyFor('GET', '__proto__')).toBeNull();
  });
});

describe('the window every instance has to agree on', () => {
  it('truncates to a multiple of the window since the epoch', () => {
    const at = new Date('2026-03-10T08:07:31.500Z');

    // Two Edge Function instances counting into different windows would each
    // enforce their own limit, which is the whole failure this avoids.
    expect(windowStart(at, 300).toISOString()).toBe('2026-03-10T08:05:00.000Z');
    expect(windowStart(at, 3600).toISOString()).toBe('2026-03-10T08:00:00.000Z');
  });

  it('puts two instants in the same window when they belong in one', () => {
    const first = windowStart(new Date('2026-03-10T08:00:00.000Z'), 3600);
    const second = windowStart(new Date('2026-03-10T08:59:59.999Z'), 3600);
    expect(first.getTime()).toBe(second.getTime());
  });

  it('rolls over on the boundary', () => {
    const before = windowStart(new Date('2026-03-10T08:59:59.999Z'), 3600);
    const after = windowStart(new Date('2026-03-10T09:00:00.000Z'), 3600);
    expect(after.getTime()).toBeGreaterThan(before.getTime());
  });
});

describe('whose allowance is being spent', () => {
  function context(actor: RequestContext['actor']): RequestContext {
    return { actor } as RequestContext;
  }

  it('separates an employee from a customer user with the same id', () => {
    const asEmployee = subjectOf(
      context({ kind: 'employee', employeeId: 'shared-id' } as RequestContext['actor']),
    );
    const asCustomer = subjectOf(
      context({ kind: 'customer_user', customerUserId: 'shared-id' } as RequestContext['actor']),
    );

    expect(asEmployee).not.toBe(asCustomer);
  });

  it('carries no name, address or telephone number', () => {
    // The counter table is operational. A subject that identified a person by
    // anything but an opaque id would make it personal data.
    const subject = subjectOf(
      context({ kind: 'employee', employeeId: 'employee-1' } as RequestContext['actor']),
    );
    expect(subject).toBe('employee:employee-1');
  });
});
