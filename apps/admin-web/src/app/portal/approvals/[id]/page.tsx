import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { getOverage, listSites, submitCustomerOverageDecision } from '@argaman/api-client';
import type { OverageApproval } from '@argaman/api-client';
import { impliedHourlyRate } from '@argaman/business-rules';
import { ACCOUNT_OWNER_ONLY, customerDecisionGate, isAccountOwner } from '@argaman/client-core';
import { asBranded } from '@argaman/shared-types';
import type { MoneyString } from '@argaman/shared-types';

import {
  Badge,
  CancelLink,
  Card,
  DataTable,
  ErrorPanel,
  Field,
  FieldGrid,
  FormCard,
  FormError,
  FormSuccess,
  HiddenField,
  LinkButton,
  Note,
  PageHeader,
  Section,
  SelectField,
  StatusBadge,
  SubmitButton,
  TextAreaField,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { formatInstant, formatMinutes, formatMoney, orDash } from '@/lib/format';
import { optionalTextField, runAction, textField, withDone, withError } from '@/lib/forms';
import { OVERAGE_STATUS_LABELS } from '@/lib/labels';
import { currentCustomer, newChangeId } from '@/lib/portal';

export const dynamic = 'force-dynamic';

/**
 * One request for extra time, and the decision only the account owner can make.
 *
 * Three things about it are load-bearing:
 *
 *   * The figure shown is the technician's estimate, unmodified. No rate is
 *     stored anywhere in the schema, so the hourly rate below is derived from
 *     this estimate — which is also how the server derives the rate it
 *     snapshots against the approval. The two cannot disagree.
 *   * The decision carries the version it was made against. If the office has
 *     already recorded an answer by telephone, or handed the request to the
 *     manual track, this one is refused rather than overwriting it, and the
 *     page reloads with what the record actually became.
 *   * A rejection is a decision and is recorded as one. It is not the same as
 *     not answering, which is what sends the request to the office.
 *
 * Approving and rejecting get different change ids because they are different
 * requests: the server refuses one key reused with a changed body, and rightly.
 */

function overageHref(id: string): string {
  return `/portal/approvals/${id}`;
}

async function decide(formData: FormData) {
  'use server';

  const id = textField(formData, 'overage_id');
  const decision = textField(formData, 'decision') === 'rejected' ? 'rejected' : 'approved';
  const expected = textField(formData, 'expected_version');
  const changeId = textField(formData, decision === 'approved' ? 'key_approved' : 'key_rejected');

  const failure = await runAction(async () => {
    await submitCustomerOverageDecision(
      serverApiClient(),
      id,
      {
        decision,
        note: optionalTextField(formData, 'note'),
        expected_version: expected === '' ? null : Number(expected),
        client_change_id: changeId === '' ? null : changeId,
      },
      changeId === '' ? {} : { idempotencyKey: changeId },
    );
  });

  revalidatePath(overageHref(id));

  // A refusal reopens the decision step, so the reason is read beside it.
  if (failure !== null) redirect(withError(`${overageHref(id)}?step=decide`, failure));
  redirect(withDone(overageHref(id)));
}

export default async function PortalApprovalPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; done?: string; step?: string }>;
}) {
  const { id } = await params;
  const { error, done, step } = await searchParams;
  const customer = await currentCustomer();

  if (customer === null || !isAccountOwner(customer)) {
    return (
      <>
        <PageHeader title="בקשה לתוספת זמן" backHref="/portal/approvals" backLabel="חזרה לרשימה" />
        <Note>{ACCOUNT_OWNER_ONLY}</Note>
      </>
    );
  }

  const client = serverApiClient();

  try {
    const [overage, sites] = await Promise.all([
      getOverage(client, id),
      listSites(client, { limit: 100 }),
    ]);
    const siteName = sites.items.find((site) => site.id === overage.site_id)?.name ?? null;
    const gate = customerDecisionGate({ status: overage.status, role: customer.role });
    const hourlyRate = impliedHourlyRate({
      estimatedExtraCost: asBranded<MoneyString>(overage.estimated_extra_cost),
      estimatedExtraMinutes: overage.estimated_extra_minutes,
    });

    const approvalColumns: readonly Column<OverageApproval>[] = [
      {
        header: 'ההחלטה',
        cell: (approval) =>
          approval.decision === 'approved' ? (
            <Badge label="אושר" tone="positive" />
          ) : (
            <Badge label="נדחה" tone="danger" />
          ),
      },
      {
        header: 'נרשמה',
        cell: (approval) =>
          approval.approval_channel === 'customer_digital' ? 'באזור האישי' : 'על ידי המשרד',
      },
      {
        header: 'לפי שעה',
        cell: (approval) => formatMoney(approval.rate_at_time_of_approval),
        numeric: true,
      },
      { header: 'הערה', cell: (approval) => orDash(approval.note) },
      { header: 'מועד', cell: (approval) => formatInstant(approval.decided_at) },
    ];

    return (
      <>
        <PageHeader
          title={siteName ?? 'תוספת זמן'}
          backHref="/portal/approvals"
          backLabel="חזרה לרשימה"
          actions={
            <StatusBadge status={overage.status} label={OVERAGE_STATUS_LABELS[overage.status]} />
          }
        />

        <FormError code={error} />
        <FormSuccess message={done === '1' ? 'ההחלטה נרשמה.' : undefined} />

        <Card>
          <FieldGrid>
            <Field
              label="תוספת זמן מוערכת"
              value={formatMinutes(overage.estimated_extra_minutes)}
            />
            <Field label="עלות מוערכת" value={formatMoney(overage.estimated_extra_cost)} />
            <Field label="לפי שעה" value={formatMoney(hourlyRate)} />
            <Field label="נפתחה" value={formatInstant(overage.created_at)} />
          </FieldGrid>
        </Card>

        <Section title="הסיבה שנרשמה">
          <Card>
            <p className="text-sm whitespace-pre-wrap">{overage.reason}</p>
          </Card>
          {overage.emergency_proceed && (
            <p className="mt-3 text-sm text-muted">
              העבודה סומנה כדחופה והטכנאי המשיך בה כדי למנוע נזק. האישור כאן הוא על התשלום, ולא על
              ביצוע העבודה.
            </p>
          )}
        </Section>

        <Section title="ההחלטה שנרשמה">
          <DataTable
            columns={approvalColumns}
            rows={overage.approvals}
            rowKey={(approval) => `${approval.decided_at}-${approval.decision}`}
            empty="טרם נרשמה החלטה."
          />
        </Section>

        <Section title="ההחלטה שלכם">
          {/*
           * The decision opens as a query-param second step (round 2c): the
           * page states the request; committing an answer is one deliberate
           * click further.
           */}
          {gate.ok && step !== 'decide' && (
            <LinkButton href={`${overageHref(overage.id)}?step=decide`} label="רישום ההחלטה" />
          )}
          {gate.ok && step === 'decide' && (
            <FormCard
              title="אישור או דחייה"
              description={`לאשר תוספת של ${formatMinutes(overage.estimated_extra_minutes)} בעלות ${formatMoney(overage.estimated_extra_cost)}? דחייה פירושה שהעבודה הנוספת לא תבוצע.`}
              action={decide}
            >
              <HiddenField name="overage_id" value={overage.id} />
              <HiddenField name="expected_version" value={String(overage.version)} />
              <HiddenField name="key_approved" value={newChangeId()} />
              <HiddenField name="key_rejected" value={newChangeId()} />
              <SelectField
                name="decision"
                label="ההחלטה"
                required
                options={[
                  { value: 'approved', label: 'אישור תוספת הזמן' },
                  { value: 'rejected', label: 'דחיית הבקשה' },
                ]}
              />
              <TextAreaField name="note" label="הערה (לא חובה)" rows={2} />
              <SubmitButton label="רישום ההחלטה" />
              <CancelLink href={overageHref(overage.id)} />
            </FormCard>
          )}
          {!gate.ok && <Note>{gate.message}</Note>}
        </Section>
      </>
    );
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }
}
