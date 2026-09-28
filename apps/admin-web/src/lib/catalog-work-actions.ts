'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  cancelSurcharge,
  createCustomerPaymentTerms,
  createSiteContractTerms,
  decideSosBilling,
  decideSurchargeAsCustomer,
  markSosDeparted,
  recordSurchargeDecision,
  requestSurcharge,
  setTicketTier,
} from '@argaman/api-client';
import type { SurchargeChannel } from '@argaman/api-client';

import { serverApiClient } from '@/lib/api';
import { localInputToInstant } from '@/lib/crm';
import { optionalTextField, runAction, textField, withDone, withError } from '@/lib/forms';

/**
 * Server actions for the maintenance catalog at work and the SOS departure
 * (DECISIONS.md sections 39 and 40). Every action returns to the screen it
 * was sent from (the form's `back`), with the refusal's code or "done".
 */

function backOf(formData: FormData): string {
  const back = textField(formData, 'back');
  // Only a path inside this application: never a URL a form could smuggle in.
  return back.startsWith('/') && !back.startsWith('//') ? back : '/dashboard';
}

function finish(back: string, failure: string | null): never {
  revalidatePath(back.split('?')[0] ?? back);
  if (failure !== null) redirect(withError(back, failure));
  redirect(withDone(back));
}

/** A catalog surcharge proposed on a ticket, visit or call. */
export async function requestSurchargeAction(formData: FormData) {
  const back = backOf(formData);
  const kind = textField(formData, 'source_kind');
  const sourceId = textField(formData, 'source_id');
  const failure = await runAction(async () => {
    await requestSurcharge(
      serverApiClient(),
      {
        surcharge_id: textField(formData, 'surcharge_id'),
        ticket_id: kind === 'ticket' ? sourceId : null,
        visit_id: kind === 'visit' ? sourceId : null,
        sos_request_id: kind === 'sos' ? sourceId : null,
        note: optionalTextField(formData, 'note'),
      },
      { idempotencyKey: textField(formData, 'client_change_id') },
    );
  });
  finish(back, failure);
}

/** The office records a decision given by phone, WhatsApp, e-mail or in person. */
export async function recordSurchargeDecisionAction(formData: FormData) {
  const back = backOf(formData);
  const failure = await runAction(async () => {
    await recordSurchargeDecision(
      serverApiClient(),
      textField(formData, 'surcharge_application_id'),
      {
        decision: textField(formData, 'decision') === 'declined' ? 'declined' : 'approved',
        channel: textField(formData, 'channel') as Exclude<SurchargeChannel, 'in_app'>,
        approver_name: textField(formData, 'approver_name'),
        reason: optionalTextField(formData, 'reason'),
      },
    );
  });
  finish(back, failure);
}

/** The account owner decides in the portal. */
export async function customerSurchargeDecisionAction(formData: FormData) {
  const back = backOf(formData);
  const failure = await runAction(async () => {
    await decideSurchargeAsCustomer(
      serverApiClient(),
      textField(formData, 'surcharge_application_id'),
      {
        decision: textField(formData, 'decision') === 'declined' ? 'declined' : 'approved',
        reason: optionalTextField(formData, 'reason'),
      },
    );
  });
  finish(back, failure);
}

export async function cancelSurchargeAction(formData: FormData) {
  const back = backOf(formData);
  const failure = await runAction(async () => {
    await cancelSurcharge(serverApiClient(), textField(formData, 'surcharge_application_id'));
  });
  finish(back, failure);
}

/** Plans a ticket against a catalog tier, or clears it. */
export async function setTicketTierAction(formData: FormData) {
  const back = backOf(formData);
  const tier = textField(formData, 'maintenance_tier_id');
  const failure = await runAction(async () => {
    await setTicketTier(serverApiClient(), textField(formData, 'ticket_id'), {
      maintenance_tier_id: tier === '' ? null : tier,
    });
  });
  finish(back, failure);
}

/** The technician signs their departure from the site (DECISIONS.md §39). */
export async function markSosDepartedAction(formData: FormData) {
  const back = backOf(formData);
  const failure = await runAction(async () => {
    await markSosDeparted(serverApiClient(), textField(formData, 'sos_id'));
  });
  finish(back, failure);
}

/**
 * Management decides a call closed without a departure: bill it to a
 * departure it records (Jerusalem wall clock), or waive it (§39).
 */
export async function decideSosBillingAction(formData: FormData) {
  const back = backOf(formData);
  const id = textField(formData, 'sos_id');
  const reason = textField(formData, 'reason');
  const decision = textField(formData, 'decision');
  const failure = await runAction(async () => {
    if (decision === 'waive') {
      await decideSosBilling(serverApiClient(), id, { decision: 'waive', reason });
      return;
    }
    const departedAt = localInputToInstant(optionalTextField(formData, 'departed_at_local'));
    await decideSosBilling(serverApiClient(), id, {
      decision: 'bill',
      // An empty or malformed box reaches the server as an invalid instant and
      // is refused there with the field named, rather than guessed at here.
      departed_at: departedAt ?? '',
      reason,
    });
  });
  finish(back, failure);
}

/**
 * A new version of a site's contract terms (DECISIONS.md §37). Management
 * only; the server refuses anyone else and a schedule that opens Friday. An
 * empty field means the price list or the default window, never zero.
 */
export async function createContractTermsAction(formData: FormData) {
  const back = backOf(formData);
  const siteId = textField(formData, 'site_id');
  const useDefault = formData.get('default_schedule') === '1';
  const schedule = useDefault
    ? null
    : [0, 1, 2, 3, 4, 5, 6].map((day) => {
        // Friday is never a service day; the form does not offer it.
        if (day === 5 || formData.get(`day_${String(day)}_open`) !== '1') return null;
        return {
          open: textField(formData, `day_${String(day)}_from`),
          close: textField(formData, `day_${String(day)}_to`),
        };
      });
  const rate = optionalTextField(formData, 'agreed_sos_rate');
  const failure = await runAction(async () => {
    await createSiteContractTerms(serverApiClient(), siteId, {
      service_schedule: schedule,
      night_coverage: formData.get('night_coverage') === '1',
      agreed_sos_rate: rate === null ? null : rate.replace(/,/g, ''),
      notes: optionalTextField(formData, 'notes'),
      valid_from: textField(formData, 'valid_from'),
      change_reason: optionalTextField(formData, 'change_reason'),
    });
  });
  finish(back, failure);
}

export async function createCustomerPaymentTermsAction(formData: FormData) {
  const back = backOf(formData);
  const customerId = textField(formData, 'customer_id');
  const billingMethod = textField(formData, 'billing_method');
  const isMonthly = billingMethod === 'monthly';
  const lateFee = optionalTextField(formData, 'late_fee_percent');
  const creditLimit = optionalTextField(formData, 'credit_limit');

  const failure = await runAction(async () => {
    await createCustomerPaymentTerms(serverApiClient(), customerId, {
      billing_method: isMonthly ? 'monthly' : 'per_charge',
      invoice_day_of_month: isMonthly ? Number(textField(formData, 'invoice_day_of_month')) : null,
      due_day_of_month: isMonthly ? Number(textField(formData, 'due_day_of_month')) : null,
      due_days_after_charge: isMonthly
        ? null
        : Number(textField(formData, 'due_days_after_charge')),
      late_fee_percent: lateFee === null ? null : lateFee.replace(/,/g, ''),
      credit_limit: creditLimit === null ? null : creditLimit.replace(/,/g, ''),
      notes: optionalTextField(formData, 'notes'),
      valid_from: textField(formData, 'valid_from'),
      change_reason: optionalTextField(formData, 'change_reason'),
    });
  });
  finish(back, failure);
}
