import { describe, expect, it } from 'vitest';

import type { CurrentActor } from '@argaman/api-client';
import { OVERAGE_STATUSES } from '@argaman/shared-types';
import type { OverageStatus } from '@argaman/shared-types';

import {
  ACCOUNT_OWNER_ONLY,
  asCustomer,
  isAccountOwner,
} from '../../apps/customer-app/src/lib/actor.ts';
import {
  awaitingDecision,
  customerDecisionGate,
} from '../../apps/customer-app/src/lib/approvals.ts';

/**
 * The one decision the customer app makes that costs money.
 *
 * The rule itself lives in `@argaman/business-rules` and the server runs it
 * before writing anything, so nothing here is a security boundary. What these
 * cases hold is that the app asks that rule rather than restating it — a screen
 * with its own idea of who may approve spend is a screen that will eventually
 * offer a button the server refuses, to the one person who should never see it.
 */

function actor(overrides: Partial<CurrentActor> = {}): CurrentActor {
  return {
    actor_type: 'customer_user',
    id: 'customer-user-1',
    full_name: 'בעל החשבון',
    all_sites: false,
    site_ids: ['site-1'],
    role: 'primary_account_owner',
    customer_id: 'customer-1',
    customer_name: 'מאפייה',
    ...overrides,
  } as CurrentActor;
}

describe('who is holding the phone', () => {
  it('recognises a customer user', () => {
    expect(asCustomer(actor())?.customer_id).toBe('customer-1');
  });

  it('refuses to treat a member of staff as a customer', () => {
    const employee = {
      actor_type: 'employee',
      id: 'employee-1',
      full_name: 'עובדת משרד',
      all_sites: true,
      site_ids: [],
      role: 'office_staff',
      customer_id: null,
      customer_name: null,
    } as unknown as CurrentActor;

    // Staff hold accounts too, and the session provider will happily resolve
    // one. Every customer-scoped screen has to be able to tell.
    expect(asCustomer(employee)).toBeNull();
    expect(isAccountOwner(employee)).toBe(false);
  });

  it('treats a signed-out app as nobody rather than as everybody', () => {
    expect(asCustomer(null)).toBeNull();
    expect(isAccountOwner(null)).toBe(false);
  });

  it('separates the two customer roles', () => {
    expect(isAccountOwner(actor())).toBe(true);
    expect(isAccountOwner(actor({ role: 'site_employee' }))).toBe(false);
  });
});

describe('whether the two buttons are offered', () => {
  it('offers them to the account owner on a request that is waiting', () => {
    const gate = customerDecisionGate({
      status: 'pending_customer_approval',
      role: 'primary_account_owner',
    });

    expect(gate.ok).toBe(true);
    expect(gate.message).toBeNull();
  });

  it('refuses a site employee, and says why in the rule the server uses', () => {
    const gate = customerDecisionGate({
      status: 'pending_customer_approval',
      role: 'site_employee',
    });

    expect(gate.ok).toBe(false);
    // The wording comes from the shared business rule, not from this screen.
    expect(gate.message).toContain('בעל החשבון');
  });

  it('refuses every state except the one that is waiting for the customer', () => {
    const decidable = OVERAGE_STATUSES.filter(
      (status) => customerDecisionGate({ status, role: 'primary_account_owner' }).ok,
    );

    expect(decidable).toEqual(['pending_customer_approval']);
  });

  it('names what happened to a request that has already been decided', () => {
    const gate = customerDecisionGate({ status: 'approved', role: 'primary_account_owner' });

    expect(gate.ok).toBe(false);
    // In words. The shared rule reports this as `הסטטוס כבר approved`, which
    // names the enum value, and a customer should not be shown one.
    expect(gate.message).toContain('אושר');
    expect(gate.message).not.toContain('approved');
  });

  it('says a request handed to the office is no longer the customer to decide', () => {
    const gate = customerDecisionGate({
      status: 'pending_manual_approval',
      role: 'primary_account_owner',
    });

    expect(gate.ok).toBe(false);
    expect(gate.message).toContain('ממתין לאישור ידני');
  });
});

describe('which requests belong under "waiting for you"', () => {
  const items: { id: string; status: OverageStatus }[] = [
    { id: 'a', status: 'pending_customer_approval' },
    { id: 'b', status: 'approved' },
    { id: 'c', status: 'pending_manual_approval' },
    { id: 'd', status: 'management_reviewed' },
  ];

  it('keeps only what the customer is actually being asked about', () => {
    // An overage inside the twenty-minute tolerance is approved on creation and
    // was never anybody's decision; one on the manual track belongs to the
    // office. Neither is a question for this person.
    expect(awaitingDecision(items).map((item) => item.id)).toEqual(['a']);
  });

  it('returns nothing rather than everything when there is nothing waiting', () => {
    expect(
      awaitingDecision(items.filter((item) => item.status !== 'pending_customer_approval')),
    ).toEqual([]);
  });
});

describe('the refusal shown where an account-owner screen would be', () => {
  it('tells a site employee who can help rather than only that they cannot', () => {
    expect(ACCOUNT_OWNER_ONLY).toContain('בעל החשבון');
  });
});
