import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  assignVisit,
  cancelVisit,
  getVisit,
  listEmployees,
  listVisitChecklists,
  updateVisitStatus,
} from '@argaman/api-client';
import type { ChecklistInstance, DayVisit, EmployeeSummary } from '@argaman/api-client';
import { canRaiseOverage } from '@argaman/client-core';
import { VISIT_STATUSES } from '@argaman/shared-types';
import type { VisitStatus } from '@argaman/shared-types';

import {
  Card,
  CheckboxField,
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
import { RaiseOverageForm } from '@/components/raise-overage-form';
import type { Column } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatDateLong, formatInstant, formatMinutes, formatTime, orDash } from '@/lib/format';
import {
  multiField,
  optionalTextField,
  runAction,
  textField,
  withDone,
  withError,
} from '@/lib/forms';
import { TICKET_PRIORITY_LABELS, TICKET_STATUS_LABELS, VISIT_STATUS_LABELS } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * One visit: the work on it, who is going, and the checklists filled in there.
 *
 * The checklists are shown and not editable. The API authorises filling one in
 * as `visits`/`update_status` for the technician assigned to the visit, which
 * is the right rule — the person who records what was checked is the person
 * who was standing in front of the equipment — so the office reads them here
 * and fills them in nowhere.
 */

type VisitTicket = DayVisit['tickets'][number];

function visitHref(visitId: string): string {
  return `/scheduling/${visitId}`;
}

async function assign(formData: FormData) {
  'use server';

  const visitId = textField(formData, 'visit_id');
  const employeeIds = multiField(formData, 'employee_id');

  if (employeeIds.length === 0) {
    redirect(withError(visitHref(visitId), 'VALIDATION_FAILED'));
  }

  const failure = await runAction(async () => {
    await assignVisit(serverApiClient(), visitId, {
      assignments: employeeIds.map((employee_id) => ({
        employee_id,
        role_on_visit: 'primary' as const,
      })),
    });
  });

  revalidatePath(visitHref(visitId));

  if (failure !== null) redirect(withError(visitHref(visitId), failure));
  redirect(withDone(visitHref(visitId)));
}

async function changeStatus(formData: FormData) {
  'use server';

  const visitId = textField(formData, 'visit_id');
  const expected = textField(formData, 'expected_version');

  const failure = await runAction(async () => {
    await updateVisitStatus(serverApiClient(), visitId, {
      status: textField(formData, 'status') as VisitStatus,
      expected_version: expected === '' ? null : Number(expected),
    });
  });

  revalidatePath(visitHref(visitId));

  if (failure !== null) redirect(withError(visitHref(visitId), failure));
  redirect(withDone(visitHref(visitId)));
}

async function cancel(formData: FormData) {
  'use server';

  const visitId = textField(formData, 'visit_id');

  const failure = await runAction(async () => {
    await cancelVisit(serverApiClient(), visitId, {
      reason: optionalTextField(formData, 'reason'),
    });
  });

  revalidatePath(visitHref(visitId));

  if (failure !== null) redirect(withError(visitHref(visitId), failure));
  redirect(withDone(visitHref(visitId)));
}

export default async function VisitPage({
  params,
  searchParams,
}: {
  params: Promise<{ visitId: string }>;
  searchParams: Promise<{ error?: string; done?: string }>;
}) {
  const { visitId } = await params;
  const { error, done } = await searchParams;
  const client = serverApiClient();
  const actor = await currentActor();
  const mayDispatch = hasRole(actor, ['owner_admin', 'office_staff', 'senior_technician']);
  const mayCancel = hasRole(actor, ['owner_admin', 'office_staff']);
  // A technician's visit read is own-scope: reaching this page means they are
  // assigned to the visit. A senior technician may not raise one at all.
  const mayRaiseOverage = canRaiseOverage(actor, { isOwnWork: true });

  try {
    // One round trip. The visit is the screen and is not softened; the
    // checklists and the technician list each fail on their own.
    const [visit, checklists, technicians] = await Promise.all([
      getVisit(client, visitId),
      listVisitChecklists(client, visitId).catch(() => null),
      listEmployees(client, { role: 'technician' }).catch(() => [] as EmployeeSummary[]),
    ]);

    const ticketColumns: readonly Column<VisitTicket>[] = [
      {
        header: 'קריאה',
        cell: (ticket) => <RowLink href={`/tickets/${ticket.id}`} label={ticket.title} />,
      },
      {
        header: 'סטטוס',
        cell: (ticket) => (
          <StatusBadge status={ticket.status} label={TICKET_STATUS_LABELS[ticket.status]} />
        ),
      },
      {
        header: 'דחיפות',
        cell: (ticket) => (
          <StatusBadge status={ticket.priority} label={TICKET_PRIORITY_LABELS[ticket.priority]} />
        ),
      },
      {
        header: 'תמונת סיום',
        cell: (ticket) => (ticket.has_after_photo ? 'יש' : 'אין'),
      },
    ];

    return (
      <>
        <PageHeader
          title={`${visit.site_name} · ${formatDateLong(visit.scheduled_date)}`}
          description={visit.site_address}
          backHref="/scheduling"
          backLabel="חזרה ללוח הביקורים"
          actions={<StatusBadge status={visit.status} label={VISIT_STATUS_LABELS[visit.status]} />}
        />

        <FormError code={error} />
        <FormSuccess message={done === '1' ? 'הפעולה בוצעה.' : undefined} />

        <Card>
          <FieldGrid>
            <Field label="שעת התחלה" value={formatTime(visit.scheduled_start_time)} />
            <Field label="משך מתוכנן" value={formatMinutes(visit.planned_duration_minutes)} />
            <Field label="התחלה בפועל" value={formatInstant(visit.actual_start_at)} />
            <Field label="סיום בפועל" value={formatInstant(visit.actual_end_at)} />
            <Field label="גרסה" value={String(visit.version)} />
            <Field label="כל הקריאות נסגרו" value={visit.all_tickets_terminal ? 'כן' : 'לא'} />
            <Field
              label="האתר"
              value={<RowLink href={`/customers/${visit.site_id}`} label="כרטיס האתר" />}
            />
          </FieldGrid>
        </Card>

        <Section title="העבודה בביקור">
          <DataTable
            columns={ticketColumns}
            rows={visit.tickets}
            rowKey={(ticket) => ticket.id}
            empty="אין קריאות משויכות לביקור הזה."
          />
        </Section>

        <Section
          title="רשימות בדיקה"
          description="הרשימות ממולאות באפליקציית הטכנאי, על ידי הטכנאי המשובץ לביקור. המשרד קורא אותן כאן."
        >
          <ChecklistTable checklists={checklists} />
        </Section>

        <Section title="פעולות">
          <div className="grid gap-3 lg:grid-cols-2">
            {mayDispatch && technicians.length > 0 && (
              <FormCard
                title="שיבוץ טכנאים"
                description="הרשימה נשלחת במלואה: טכנאי שלא סומן יוסר מהביקור."
                action={assign}
              >
                <HiddenField name="visit_id" value={visit.id} />
                {technicians.map((technician) => (
                  <CheckboxField
                    key={technician.id}
                    name="employee_id"
                    value={technician.id}
                    label={technician.full_name}
                  />
                ))}
                <SubmitButton label="שיבוץ" />
              </FormCard>
            )}

            <FormCard
              title="שינוי סטטוס הביקור"
              description="המעברים המותרים נאכפים בשרת; סטטוס שאינו חוקי יידחה עם הסבר."
              action={changeStatus}
            >
              <HiddenField name="visit_id" value={visit.id} />
              <HiddenField name="expected_version" value={String(visit.version)} />
              <SelectField
                name="status"
                label="סטטוס חדש"
                required
                defaultValue={visit.status}
                options={VISIT_STATUSES.map((value) => ({
                  value,
                  label: VISIT_STATUS_LABELS[value],
                }))}
              />
              <SubmitButton label="עדכון" />
            </FormCard>

            {mayCancel && (
              <FormCard
                title="ביטול הביקור"
                description="כלל שבעת הימים ותנאי הביטול נאכפים בשרת. הסיבה נרשמת לצורך התיעוד במסך זה בלבד — היא אינה נשמרת בביקור."
                action={cancel}
              >
                <HiddenField name="visit_id" value={visit.id} />
                <TextAreaField name="reason" label="סיבת הביטול" rows={2} />
                <SubmitButton label="ביטול הביקור" tone="danger" />
              </FormCard>
            )}

            {mayRaiseOverage && <RaiseOverageForm kind="visit" sourceId={visit.id} />}
          </div>
        </Section>
      </>
    );
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }
}

function ChecklistTable({ checklists }: { checklists: ChecklistInstance[] | null }) {
  if (checklists === null) {
    return (
      <Card>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          אין לך הרשאה לקרוא רשימות בדיקה.
        </p>
      </Card>
    );
  }

  const columns: readonly Column<ChecklistInstance>[] = [
    { header: 'הרשימה', cell: (instance) => instance.template_name },
    {
      header: 'פריטים שנרשמו',
      cell: (instance) => String(Object.keys(instance.results).length),
      numeric: true,
    },
    {
      header: 'הושלמה',
      cell: (instance) =>
        instance.completed_at === null ? 'טרם' : formatInstant(instance.completed_at),
    },
    { header: 'גרסה', cell: (instance) => String(instance.version), numeric: true },
    { header: 'נפתחה', cell: (instance) => orDash(formatInstant(instance.created_at)) },
  ];

  return (
    <DataTable
      columns={columns}
      rows={checklists}
      rowKey={(instance) => instance.id}
      empty="לא נפתחו רשימות בדיקה בביקור הזה."
    />
  );
}
