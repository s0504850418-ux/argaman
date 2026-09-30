import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  getOverage,
  handOverageToManual,
  recordManualOverageApproval,
  reviewOverage,
} from '@argaman/api-client';
import type { OverageApproval } from '@argaman/api-client';
import { describeRaisedOverage, overageNextStep } from '@argaman/client-core';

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
  PageHeader,
  RowLink,
  Section,
  SelectField,
  StatusBadge,
  SubmitButton,
  TextAreaField,
} from '@/components/ui';
import { NavRow, NavRows } from '@/components/entity-ui';
import type { Column } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatInstant, formatMinutes, formatMoney, orDash } from '@/lib/format';
import { optionalTextField, runAction, textField, withDone, withError } from '@/lib/forms';
import { OVERAGE_STATUS_LABELS } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * One overage, and the decisions recorded against it.
 *
 * Three actions live here and one deliberately does not. The customer's own
 * digital approval is refused to every employee by the API — only the account
 * owner may make it, from their own app — so there is no form for it here, and
 * a screen that offered one would be offering a button that always fails.
 *
 * What the office does instead is record the answer that arrived by telephone,
 * with a note saying how it arrived. That note is required by the API and it
 * is the whole point of the manual track: an approval nobody can trace is not
 * an approval.
 *
 * The rate on each decision is a snapshot taken when it was made. It is shown
 * and never recalculated — the customer agreed to a figure, not to a formula.
 */

function overageHref(id: string): string {
  return `/approvals/${id}`;
}

async function recordDecision(formData: FormData) {
  'use server';

  const id = textField(formData, 'overage_id');
  const expected = textField(formData, 'expected_version');

  const failure = await runAction(async () => {
    await recordManualOverageApproval(serverApiClient(), id, {
      decision: textField(formData, 'decision') === 'rejected' ? 'rejected' : 'approved',
      note: textField(formData, 'note'),
      expected_version: expected === '' ? null : Number(expected),
    });
  });

  revalidatePath(overageHref(id));

  if (failure !== null) redirect(withError(`${overageHref(id)}?step=decision`, failure));
  redirect(withDone(overageHref(id)));
}

async function handToManual(formData: FormData) {
  'use server';

  const id = textField(formData, 'overage_id');

  const failure = await runAction(async () => {
    await handOverageToManual(serverApiClient(), id, {
      note: optionalTextField(formData, 'note'),
    });
  });

  revalidatePath(overageHref(id));

  if (failure !== null) redirect(withError(`${overageHref(id)}?step=manual`, failure));
  redirect(withDone(overageHref(id)));
}

async function review(formData: FormData) {
  'use server';

  const id = textField(formData, 'overage_id');
  const expected = textField(formData, 'expected_version');

  const failure = await runAction(async () => {
    await reviewOverage(serverApiClient(), id, {
      note: optionalTextField(formData, 'note'),
      expected_version: expected === '' ? null : Number(expected),
    });
  });

  revalidatePath(overageHref(id));

  if (failure !== null) redirect(withError(`${overageHref(id)}?step=review`, failure));
  redirect(withDone(overageHref(id)));
}

export default async function OveragePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; done?: string; raised?: string; step?: string }>;
}) {
  const { id } = await params;
  const { error, done, raised, step: stepParam } = await searchParams;
  const step = stepParam === undefined || stepParam === '' ? null : stepParam;
  const actor = await currentActor();
  const mayDecide = hasRole(actor, ['owner_admin', 'office_staff']);
  const mayReview = hasRole(actor, ['owner_admin']);

  try {
    const overage = await getOverage(serverApiClient(), id);

    const approvalColumns: readonly Column<OverageApproval>[] = [
      {
        header: 'ערוץ',
        cell: (approval) =>
          approval.approval_channel === 'customer_digital'
            ? 'אישור דיגיטלי של הלקוח'
            : 'תיעוד ידני',
      },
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
        header: 'תעריף בעת ההחלטה',
        cell: (approval) => formatMoney(approval.rate_at_time_of_approval),
        numeric: true,
      },
      { header: 'תיעוד', cell: (approval) => orDash(approval.note) },
      { header: 'מתי', cell: (approval) => formatInstant(approval.decided_at) },
    ];

    const waiting =
      overage.status === 'pending_customer_approval' ||
      overage.status === 'pending_manual_approval';

    return (
      <>
        <PageHeader
          title="בקשה לזמן נוסף"
          backHref="/approvals"
          backLabel="חזרה לרשימת הבקשות"
          actions={
            <StatusBadge status={overage.status} label={OVERAGE_STATUS_LABELS[overage.status]} />
          }
        />

        <FormError code={error} />
        <FormSuccess message={done === '1' ? 'הפעולה נרשמה.' : undefined} />
        <FormSuccess message={raised === '1' ? describeRaisedOverage(overage) : undefined} />

        <Card>
          <FieldGrid>
            <Field label="זמן נוסף" value={formatMinutes(overage.estimated_extra_minutes)} />
            <Field label="עלות מוערכת" value={formatMoney(overage.estimated_extra_cost)} />
            <Field label="הסיבה" value={overage.reason} />
            <Field label="בתוך הסבילות" value={overage.tolerance_applied ? 'כן' : 'לא'} />
            <Field label="המשך חירום" value={overage.emergency_proceed ? 'כן' : 'לא'} />
            <Field label="דווחה" value={formatInstant(overage.created_at)} />
            {/* Who made the latest decision — the list column moved here in
                round 2c. The suffixes are data phrasing and stay as they are. */}
            {(overage.decided_by_name ?? null) !== null && (
              <Field
                label="הוחלט על ידי"
                value={
                  overage.decided_by_customer === true
                    ? `${overage.decided_by_name ?? ''} (הלקוח, בפורטל)`
                    : (overage.decided_by_name ?? '')
                }
              />
            )}
            {(overage.management_reviewed_by_name ?? null) !== null && (
              <Field label="נבדק על ידי" value={overage.management_reviewed_by_name ?? ''} />
            )}
            <Field label="סקירת הנהלה" value={formatInstant(overage.management_reviewed_at)} />
            <Field label="השלב הבא" value={overageNextStep(overage)} />
            <Field
              label="הסניף"
              value={<RowLink href={`/customers/${overage.site_id}`} label="כרטיס הסניף" />}
            />
            {overage.ticket_id !== null && (
              <Field
                label="הקריאה"
                value={<RowLink href={`/tickets/${overage.ticket_id}`} label="פתיחת הקריאה" />}
              />
            )}
            {overage.visit_id !== null && (
              <Field
                label="הביקור"
                value={<RowLink href={`/scheduling/${overage.visit_id}`} label="פתיחת הביקור" />}
              />
            )}
            {overage.sos_request_id !== null && (
              <Field
                label="קריאת החירום"
                value={<RowLink href={`/sos/${overage.sos_request_id}`} label="פתיחת הקריאה" />}
              />
            )}
          </FieldGrid>

          <p className="mt-4 text-sm text-muted">
            הסכום הוא הערכת הטכנאי כפי שהוצגה ללקוח. המערכת אינה מחשבת אותו מחדש ואינה מחזיקה תעריף
            שעתי.
          </p>
        </Card>

        <Section
          title="ההחלטות שנרשמו"
          description="רישום בלתי הפיך של כל החלטה, עם התעריף שהיה בתוקף באותו רגע."
        >
          <DataTable
            columns={approvalColumns}
            rows={overage.approvals}
            rowKey={(approval) => `${approval.decided_at}-${approval.approval_channel}`}
            empty="טרם נרשמה החלטה. העברה למסלול ידני וסקירת הנהלה אינן נרשמות כאן."
          />
        </Section>

        <Section title="פעולות">
          {step === null && (
            <NavRows>
              {mayDecide && (
                <NavRow
                  href={`${overageHref(overage.id)}?step=decision`}
                  title="תיעוד תשובת הלקוח"
                  explanation="לתשובה שהתקבלה בטלפון או בוואטסאפ. התיעוד חובה."
                />
              )}
              {mayDecide && (
                <NavRow
                  href={`${overageHref(overage.id)}?step=manual`}
                  title="העברה למסלול ידני"
                  explanation="כשהלקוח אינו עונה לבקשה הדיגיטלית. אינה אישור."
                />
              )}
              {mayReview && (
                <NavRow
                  href={`${overageHref(overage.id)}?step=review`}
                  title="סקירת הנהלה"
                  explanation="השער האחרון לפני הכספים: בלי סקירה אין חיוב."
                />
              )}
            </NavRows>
          )}

          {step === 'decision' && mayDecide && (
            <>
              <FormCard
                title="תיעוד תשובת הלקוח"
                description="לשימוש כאשר הלקוח ענה בטלפון או בוואטסאפ. התיעוד הוא שדה חובה: אישור שאי אפשר להתחקות אחריו אינו אישור."
                action={recordDecision}
              >
                <HiddenField name="overage_id" value={overage.id} />
                <HiddenField name="expected_version" value={String(overage.version)} />
                <SelectField
                  name="decision"
                  label="ההחלטה"
                  required
                  options={[
                    { value: 'approved', label: 'הלקוח אישר' },
                    { value: 'rejected', label: 'הלקוח דחה' },
                  ]}
                />
                <TextAreaField name="note" label="כיצד התקבלה התשובה" required rows={3} />
                <SubmitButton label="רישום ההחלטה" />
              </FormCard>
              <CancelLink href={overageHref(overage.id)} />
            </>
          )}

          {step === 'manual' && mayDecide && (
            <>
              <FormCard
                title="העברה למסלול ידני"
                description="כאשר הלקוח אינו עונה לבקשה הדיגיטלית. זו אינה אישור: היא רק מעבירה את ההחלטה למשרד."
                action={handToManual}
              >
                <HiddenField name="overage_id" value={overage.id} />
                <TextAreaField name="note" label="הערה" rows={2} />
                <SubmitButton label="העברה למסלול ידני" />
              </FormCard>
              <CancelLink href={overageHref(overage.id)} />
            </>
          )}

          {step === 'review' && mayReview && (
            <>
              <FormCard
                title="סקירת הנהלה"
                description="בקשה שאושרה אינה הופכת לחיוב עד שההנהלה סוקרת אותה. זהו השער האחרון לפני הכספים."
                action={review}
              >
                <HiddenField name="overage_id" value={overage.id} />
                <HiddenField name="expected_version" value={String(overage.version)} />
                <TextAreaField name="note" label="הערת סקירה" rows={2} />
                <SubmitButton label="סקירה ואישור להנפקת חיוב" />
              </FormCard>
              <CancelLink href={overageHref(overage.id)} />
            </>
          )}

          {waiting && (
            <p className="mt-3 text-sm text-muted">
              אישור דיגיטלי של הלקוח מתבצע באפליקציית הלקוח על ידי בעל החשבון בלבד. לצוות ארגמן אין
              דרך לאשר במקומו, ולכן אין כאן טופס לכך.
            </p>
          )}
        </Section>
      </>
    );
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }
}
