import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  assignVisit,
  cancelTicket,
  getSite,
  getTicket,
  getVisit,
  listEmployees,
  listTicketAttachments,
  updateTicketStatus,
} from '@argaman/api-client';
import type { EmployeeSummary, TicketAttachmentSummary, VisitDetail } from '@argaman/api-client';
import { canRaiseOverage } from '@argaman/client-core';
import { TICKET_STATUSES } from '@argaman/shared-types';

import {
  Badge,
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
import { SurchargesSection } from '@/components/surcharges-section';
import { TicketCatalogSection } from '@/components/ticket-catalog-section';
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
 * One ticket, with the two things the office does to it: move it along, and
 * put technicians on the visit it sits on.
 *
 * The state machine is not repeated here. Every status is offered and the
 * server decides which move is legal, because STATE_MACHINES.md §1 is enforced
 * in one place and a second copy in the interface would be a second opinion —
 * one that drifts, and that a person would eventually trust over the server.
 */

function ticketHref(id: string): string {
  return `/tickets/${id}`;
}

async function changeStatus(formData: FormData) {
  'use server';

  const ticketId = textField(formData, 'ticket_id');
  const status = textField(formData, 'status');
  const expected = textField(formData, 'expected_version');

  const failure = await runAction(async () => {
    await updateTicketStatus(serverApiClient(), ticketId, {
      status: status as (typeof TICKET_STATUSES)[number],
      incomplete_reason: optionalTextField(formData, 'incomplete_reason'),
      note: optionalTextField(formData, 'note'),
      // The version the screen was rendered from. A ticket that moved while
      // this page was open is refused rather than overwritten.
      expected_version: expected === '' ? null : Number(expected),
    });
  });

  revalidatePath(ticketHref(ticketId));

  if (failure !== null) redirect(withError(ticketHref(ticketId), failure));
  redirect(withDone(ticketHref(ticketId)));
}

async function cancel(formData: FormData) {
  'use server';

  const ticketId = textField(formData, 'ticket_id');

  const failure = await runAction(async () => {
    await cancelTicket(serverApiClient(), ticketId, {
      reason: optionalTextField(formData, 'reason'),
    });
  });

  revalidatePath(ticketHref(ticketId));

  if (failure !== null) redirect(withError(ticketHref(ticketId), failure));
  redirect(withDone(ticketHref(ticketId)));
}

/**
 * Puts technicians on the visit.
 *
 * The API takes the complete set rather than a change to it, so the form
 * submits every checked person and a removal is expressed by absence. That
 * also makes a resubmitted form idempotent instead of adding a second
 * assignment for somebody who is already on the visit.
 */
async function assign(formData: FormData) {
  'use server';

  const ticketId = textField(formData, 'ticket_id');
  const visitId = textField(formData, 'visit_id');
  const employeeIds = multiField(formData, 'employee_id');

  if (visitId === '' || employeeIds.length === 0) {
    redirect(withError(ticketHref(ticketId), 'VALIDATION_FAILED'));
  }

  const failure = await runAction(async () => {
    await assignVisit(serverApiClient(), visitId, {
      assignments: employeeIds.map((employee_id) => ({
        employee_id,
        role_on_visit: 'primary' as const,
      })),
    });
  });

  revalidatePath(ticketHref(ticketId));

  if (failure !== null) redirect(withError(ticketHref(ticketId), failure));
  redirect(withDone(ticketHref(ticketId)));
}

export default async function TicketPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; done?: string }>;
}) {
  const { id } = await params;
  const { error, done } = await searchParams;
  const client = serverApiClient();

  try {
    /*
     * Two round trips, not six. Everything keyed by the ticket id alone goes
     * out with the ticket read; only the visit and the site, whose ids are on
     * the ticket, have to wait for it.
     */
    const [ticket, attachments, technicians, actor] = await Promise.all([
      getTicket(client, id),
      listTicketAttachments(client, id),
      listEmployees(client, { role: 'technician' }).catch(() => [] as EmployeeSummary[]),
      currentActor(),
    ]);

    const [visit, site] = await Promise.all([
      ticket.visit_id === null
        ? Promise.resolve(null)
        : getVisit(client, ticket.visit_id).catch(() => null),
      getSite(client, ticket.site_id).catch(() => null),
    ]);

    // A technician's ticket read is own-scope: the API returned this ticket
    // only because they are on its visit, so for them this is their own work.
    const mayRaiseOverage = canRaiseOverage(actor, { isOwnWork: true });

    return (
      <>
        <PageHeader
          title={ticket.title}
          backHref="/tickets"
          backLabel="חזרה לרשימת הקריאות"
          actions={
            <StatusBadge status={ticket.status} label={TICKET_STATUS_LABELS[ticket.status]} />
          }
        />

        <FormError code={error} />
        <FormSuccess message={done === '1' ? 'הפעולה בוצעה.' : undefined} />

        <Card>
          <FieldGrid>
            <Field
              label="סניף"
              value={
                site === null ? (
                  orDash(null)
                ) : (
                  <RowLink
                    href={`/customers/${site.id}`}
                    label={`${site.customer_name} · ${site.name}`}
                  />
                )
              }
            />
            <Field
              label="דחיפות"
              value={
                <StatusBadge
                  status={ticket.priority}
                  label={TICKET_PRIORITY_LABELS[ticket.priority]}
                />
              }
            />
            <Field label="נפתחה" value={formatInstant(ticket.created_at)} />
            {ticket.incomplete_reason !== null && (
              <Field label="סיבת אי-השלמה" value={ticket.incomplete_reason} />
            )}
          </FieldGrid>

          {ticket.description !== null && (
            <p className="mt-4 text-sm whitespace-pre-wrap">{ticket.description}</p>
          )}
        </Card>

        <TicketCatalogSection
          ticket={ticket}
          back={`/tickets/${ticket.id}`}
          mayPlan={
            hasRole(actor, ['owner_admin', 'office_staff']) ||
            hasRole(actor, ['technician', 'senior_technician'])
          }
        />

        <Section title="קבצים מצורפים">
          <Attachments attachments={attachments} />
        </Section>

        {visit !== null && (
          <Section title="הביקור">
            <VisitCard visit={visit} />
          </Section>
        )}

        <Section title="פעולות">
          <div className="grid gap-3 lg:grid-cols-2">
            <FormCard
              title="שינוי סטטוס"
              description="בחרו את המצב החדש. אם המעבר אינו אפשרי, תופיע הודעה שמסבירה למה."
              action={changeStatus}
            >
              <HiddenField name="ticket_id" value={ticket.id} />
              <HiddenField name="expected_version" value={String(ticket.version)} />
              <SelectField
                name="status"
                label="סטטוס חדש"
                required
                defaultValue={ticket.status}
                options={TICKET_STATUSES.map((value) => ({
                  value,
                  label: TICKET_STATUS_LABELS[value],
                }))}
              />
              <TextAreaField
                name="incomplete_reason"
                label="סיבת אי-השלמה (נדרשת רק כאשר הקריאה לא הושלמה)"
                rows={2}
              />
              <TextAreaField name="note" label="הערה לתיעוד" rows={2} />
              <SubmitButton label="עדכון" />
            </FormCard>

            {visit === null && (
              <Card>
                <p className="text-sm text-neutral-600 dark:text-neutral-400">
                  הקריאה אינה משויכת לביקור, ולכן אין למי לשבץ טכנאים. שיוך לביקור מתבצע בעת פתיחת
                  הקריאה או בלוח הביקורים.
                </p>
              </Card>
            )}

            {visit !== null && technicians.length > 0 && (
              <FormCard
                title={`שיבוץ טכנאים לביקור ב־${formatDateLong(visit.scheduled_date)}`}
                description="סמנו את כל הטכנאים שיהיו בביקור. טכנאי שתסירו ממנו את הסימון יוסר מהביקור."
                action={assign}
              >
                <HiddenField name="ticket_id" value={ticket.id} />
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
              title="ביטול הקריאה"
              description="אם אי אפשר לבטל את הקריאה, תופיע הודעה שמסבירה למה."
              action={cancel}
            >
              <HiddenField name="ticket_id" value={ticket.id} />
              <TextAreaField name="reason" label="סיבת הביטול" rows={2} />
              <SubmitButton label="ביטול הקריאה" tone="danger" />
            </FormCard>

            {mayRaiseOverage && <RaiseOverageForm kind="ticket" sourceId={ticket.id} />}
          </div>
        </Section>

        <SurchargesSection
          kind="ticket"
          sourceId={ticket.id}
          back={`/tickets/${ticket.id}`}
          actor={actor}
          isOwnWork
        />
      </>
    );
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }
}

function Attachments({ attachments }: { attachments: TicketAttachmentSummary[] }) {
  const columns: readonly Column<TicketAttachmentSummary>[] = [
    { header: 'סוג', cell: (attachment) => attachment.tag },
    { header: 'קובץ', cell: (attachment) => attachment.file_type },
    {
      header: 'מצב העלאה',
      cell: (attachment) =>
        attachment.upload_status === 'uploaded' ? (
          <Badge label="הועלה" tone="positive" />
        ) : (
          <Badge label="ממתין להעלאה" tone="warning" />
        ),
    },
    { header: 'נוצר', cell: (attachment) => formatInstant(attachment.created_at) },
  ];

  return (
    <DataTable
      columns={columns}
      rows={attachments}
      rowKey={(attachment) => attachment.id}
      empty="אין קבצים מצורפים לקריאה זו."
    />
  );
}

function VisitCard({ visit }: { visit: VisitDetail }) {
  return (
    <Card>
      <FieldGrid>
        <Field
          label="מועד"
          value={`${formatDateLong(visit.scheduled_date)} · ${formatTime(visit.scheduled_start_time)}`}
        />
        <Field label="סניף" value={`${visit.site_name} · ${visit.site_address}`} />
        <Field label="משך מתוכנן" value={formatMinutes(visit.planned_duration_minutes)} />
        <Field
          label="סטטוס"
          value={<StatusBadge status={visit.status} label={VISIT_STATUS_LABELS[visit.status]} />}
        />
        <Field label="התחלה בפועל" value={formatInstant(visit.actual_start_at)} />
        <Field label="סיום בפועל" value={formatInstant(visit.actual_end_at)} />
      </FieldGrid>
      <p className="mt-3 text-sm">
        <RowLink href={`/scheduling/${visit.id}`} label="פתיחת הביקור בלוח הביקורים" />
      </p>
    </Card>
  );
}
