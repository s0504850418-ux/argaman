'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { createOverage } from '@argaman/api-client';
import { isOverageSourceKind, readOverageDraft } from '@argaman/client-core';

import { serverApiClient } from '@/lib/api';
import { booleanField, moneyField, runAction, textField, withError } from '@/lib/forms';
import { OVERAGE_PROBLEM_CODES, overageSourceHref, raisedOverageHref } from '@/lib/overage-form';

/**
 * Raises a time overage from the ticket, visit or SOS screen.
 *
 * The form is read by the same function the phone uses, against the schema the
 * server validates with, and refused here before any request when it is wrong.
 * The key rendered into the form is both the idempotency key and the change id,
 * so pressing the button twice raises one overage, not two. `redirect` throws,
 * so it stays outside `runAction`.
 */
export async function raiseOverage(formData: FormData) {
  const kind = textField(formData, 'source_kind');
  const sourceId = textField(formData, 'source_id');
  const key = textField(formData, 'client_change_id');

  if (!isOverageSourceKind(kind) || sourceId === '' || key === '') {
    redirect(withError('/tickets', 'VALIDATION_FAILED'));
  }

  const back = overageSourceHref(kind, sourceId);
  const read = readOverageDraft(
    { kind, id: sourceId },
    {
      minutes: textField(formData, 'estimated_extra_minutes'),
      cost: moneyField(formData, 'estimated_extra_cost'),
      reason: textField(formData, 'reason'),
      emergencyProceed: booleanField(formData, 'emergency_proceed'),
    },
    key,
  );

  if (!read.ok) redirect(withError(back, OVERAGE_PROBLEM_CODES[read.field]));

  let raisedId: string | null = null;
  const failure = await runAction(async () => {
    const overage = await createOverage(serverApiClient(), read.body, { idempotencyKey: key });
    raisedId = overage.id;
  });

  revalidatePath(back);
  revalidatePath('/approvals');

  if (failure !== null || raisedId === null) redirect(withError(back, failure ?? 'INTERNAL_ERROR'));
  redirect(raisedOverageHref(raisedId));
}
