import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  assignVisit,
  cancelVisit,
  getVisit,
  listChecklistTemplates,
  listEmployees,
  listVisitChecklists,
  recordVisitChecklist,
  resolveVisitChangeRequest,
  updateVisitStatus,
} from '@argaman/api-client';
import type {
  ChecklistInstance,
  ChecklistTemplate,
  DayVisit,
  EmployeeSummary,
  MaintenanceDoneEntry,
  MaintenanceDueEntry,
} from '@argaman/api-client';
import { canRaiseOverage } from '@argaman/client-core';
import {
  CHECKLIST_ITEM_RESULTS,
  MAINTENANCE_FREQUENCY_LABELS,
  VISIT_STATUSES,
} from '@argaman/shared-types';
import type { ChecklistItemResult, VisitStatus } from '@argaman/shared-types';

import {
  Badge,
  CancelLink,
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
  LinkButton,
  PageHeader,
  RowLink,
  Section,
  SelectField,
  StatusBadge,
  SubmitButton,
  TextAreaField,
  TextField,
} from '@/components/ui';
import { NavRow, NavRows } from '@/components/entity-ui';
import { RaiseOverageForm } from '@/components/raise-overage-form';
import { SurchargesSection } from '@/components/surcharges-section';
import { VisitCustomerResponseCard } from '@/components/visit-change-requests';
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
import {
  CHECKLIST_RESULT_LABELS,
  TICKET_PRIORITY_LABELS,
  TICKET_STATUS_LABELS,
  VISIT_STATUS_LABELS,
} from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * One visit: the work on it, who is going, and the checklists filled in there.
 *
 * Every checklist item is its own row with its own state — done and fine,
 * done and faulty, not applicable, or not yet checked — and its own note
 * (owner decision, 2026-09-23). The server keeps each item independently and
 * merges a partial submission, so marking two items and saving is exactly
 * that: two items saved, the rest untouched. The API authorises filling in as
 * `visits`/`update_status`: the assigned technician from the phone, and
 * management or the office from here. Nothing here makes the checklist a
 * condition for closing the visit; no document does, and the rule stays.
 */

const NO_RESULT = '';

/**
 * Records the items that were set on the form, and only those.
 *
 * Field names carry the item key (`result:<key>`, `note:<key>`), so the form
 * is one per checklist rather than one per item, and an item left at "not yet
 * checked" is simply absent from what is sent — the server never sees an
 * instruction to un-check anything.
 */
async function recordChecklist(formData: FormData) {
  'use server';

  const visitId = textField(formData, 'visit_id');
  const templateId = textField(formData, 'template_id');
  const expected = textField(formData, 'expected_version');

  const results: Record<string, { result: ChecklistItemResult; note?: string | null }> = {};
  for (const [name, value] of formData.entries()) {
    if (!name.startsWith('result:') || typeof value !== 'string') continue;
    if (!(CHECKLIST_ITEM_RESULTS as readonly string[]).includes(value)) continue;
    const key = name.slice('result:'.length);
    results[key] = {
      result: value as ChecklistItemResult,
      note: optionalTextField(formData, `note:${key}`),
    };
  }

  const failure = await runAction(async () => {
    await recordVisitChecklist(serverApiClient(), visitId, {
      template_id: templateId,
      results,
      completed: false,
      expected_version: expected === '' ? null : Number(expected),
    });
  });

  revalidatePath(visitHref(visitId));

  // A refusal reopens the step the form was on, so the reason is read beside it.
  const step = textField(formData, 'step');
  if (failure !== null) redirect(withError(`${visitHref(visitId)}?step=${step}`, failure));
  redirect(withDone(visitHref(visitId)));
}

type VisitTicket = DayVisit['tickets'][number];

function visitHref(visitId: string): string {
  return `/scheduling/${visitId}`;
}

/** The steps of the actions section; the others belong to the checklists and surcharges. */
const ACTION_STEPS: readonly string[] = ['assign', 'status', 'overage', 'cancel'];

async function assign(formData: FormData) {
  'use server';

  const visitId = textField(formData, 'visit_id');
  const employeeIds = multiField(formData, 'employee_id');

  if (employeeIds.length === 0) {
    redirect(withError(`${visitHref(visitId)}?step=assign`, 'VALIDATION_FAILED'));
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

  if (failure !== null) redirect(withError(`${visitHref(visitId)}?step=assign`, failure));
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

  if (failure !== null) redirect(withError(`${visitHref(visitId)}?step=status`, failure));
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

  if (failure !== null) redirect(withError(`${visitHref(visitId)}?step=cancel`, failure));
  redirect(withDone(visitHref(visitId)));
}

/**
 * "טופל" on the customer's change request (round 2b item 8): an optional note
 * the customer is shown, and the visit leaves the change-request lists. The
 * form renders behind `?resolve=1` — the app's second-step confirmation.
 */
async function resolveChange(formData: FormData) {
  'use server';

  const visitId = textField(formData, 'visit_id');

  const failure = await runAction(async () => {
    await resolveVisitChangeRequest(serverApiClient(), visitId, {
      note: optionalTextField(formData, 'note'),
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
  searchParams: Promise<{ error?: string; done?: string; resolve?: string; step?: string }>;
}) {
  const { visitId } = await params;
  const { error, done, resolve, step: stepParam } = await searchParams;
  const step = stepParam === undefined || stepParam === '' ? null : stepParam;
  const client = serverApiClient();
  const actor = await currentActor();
  const mayDispatch = hasRole(actor, ['owner_admin', 'office_staff', 'senior_technician']);
  const mayCancel = hasRole(actor, ['owner_admin', 'office_staff']);
  // "טופל" mirrors the cancel authority: the office answers the customer.
  const mayResolveChange = mayCancel;
  const resolving = resolve === '1';
  // A technician's visit read is own-scope: reaching this page means they are
  // assigned to the visit. A senior technician may not raise one at all.
  const mayRaiseOverage = canRaiseOverage(actor, { isOwnWork: true });

  try {
    // One round trip. The visit is the screen and is not softened; the
    // checklists and the technician list each fail on their own.
    const [visit, checklists, technicians, templates] = await Promise.all([
      getVisit(client, visitId),
      listVisitChecklists(client, visitId).catch(() => null),
      listEmployees(client, { role: 'technician' }).catch(() => [] as EmployeeSummary[]),
      listChecklistTemplates(client).catch(() => [] as ChecklistTemplate[]),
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
            <Field label="כל הקריאות נסגרו" value={visit.all_tickets_terminal ? 'כן' : 'לא'} />
            {visit.status === 'cancelled' && (
              <>
                <Field label="בוטל" value={formatInstant(visit.cancelled_at ?? null)} />
                <Field label="סיבת הביטול" value={orDash(visit.cancelled_reason ?? null)} />
              </>
            )}
            <Field
              label="הסניף"
              value={<RowLink href={`/customers/${visit.site_id}`} label="כרטיס הסניף" />}
            />
          </FieldGrid>
        </Card>

        {/* The customer's answer (round 2a item 8), and "טופל" on an open
            change request (round 2b item 8): a query-param second step with
            the note the customer is shown. */}
        {visit.customer_response != null && (
          <Section
            title="תשובת הלקוח"
            actions={
              mayResolveChange &&
              visit.customer_response.action === 'request_change' &&
              visit.customer_response.resolution == null &&
              !resolving ? (
                <LinkButton href={`${visitHref(visit.id)}?resolve=1`} label="טופל" />
              ) : undefined
            }
          >
            <VisitCustomerResponseCard response={visit.customer_response} />
            {mayResolveChange &&
              resolving &&
              visit.customer_response.action === 'request_change' &&
              visit.customer_response.resolution == null && (
                <FormCard
                  title="סימון הבקשה כטופלה"
                  description="הבקשה תרד מרשימת הבקשות, והלקוח יראה באזור האישי שהמשרד טיפל בה. ההערה, אם תיכתב, תוצג ללקוח."
                  action={resolveChange}
                >
                  <HiddenField name="visit_id" value={visit.id} />
                  <TextAreaField name="note" label="הערה ללקוח (לא חובה)" rows={2} />
                  <SubmitButton label="טופל" />
                  <CancelLink href={visitHref(visit.id)} />
                </FormCard>
              )}
          </Section>
        )}

        <Section title="העבודה בביקור">
          <DataTable
            columns={ticketColumns}
            rows={visit.tickets}
            rowKey={(ticket) => ticket.id}
            empty="אין קריאות משויכות לביקור הזה."
          />
        </Section>

        {/* תחזוקה מונעת (round 2d part 2, decision 8): the plan's cycles on
            this visit and what was marked — read-only, the marking is the
            technician's, in the field app. */}
        <Section
          title="תחזוקה מונעת"
          description="מה שתוכנית האתר מבקשת בביקור הזה. הסימון נעשה באפליקציית הטכנאי."
        >
          <MaintenanceSection
            due={visit.maintenance_due ?? []}
            done={visit.maintenance_done ?? []}
          />
        </Section>

        <Section
          title="בדיקות תחזוקה"
          description="כל סעיף נשמר בנפרד, עם מצב משלו והערה. סעיף שלא סומן נשאר „טרם נבדק”. הבדיקות אינן תנאי לסגירת הביקור."
        >
          <ChecklistSection
            visitId={visit.id}
            checklists={checklists}
            templates={templates}
            // Owner condition 4 (round 2d phase B): the office reads and does
            // not fill — the form is the technician's (and the owner's, for
            // the rare correction). No permission changed: the server still
            // authorises the office; the web simply does not offer the form.
            mayFill={hasRole(actor, ['owner_admin'])}
            step={step}
          />
        </Section>

        {/* The actions: rows while nothing is open, the one open step's form
            otherwise. While a checklist or surcharge step is open, the whole
            section steps aside — one thing at a time. */}
        {(step === null || ACTION_STEPS.includes(step)) && (
          <Section title="פעולות">
            {step === null && (
              <NavRows>
                {mayDispatch && technicians.length > 0 && (
                  <NavRow
                    href={`${visitHref(visit.id)}?step=assign`}
                    title="שיבוץ טכנאים"
                    explanation="מי יהיה בביקור. הסרה של סימון מסירה מהביקור."
                  />
                )}
                <NavRow
                  href={`${visitHref(visit.id)}?step=status`}
                  title="שינוי סטטוס הביקור"
                  explanation="בחירת המצב החדש. מעבר שאינו אפשרי יוסבר."
                />
                {mayRaiseOverage && (
                  <NavRow
                    href={`${visitHref(visit.id)}?step=overage`}
                    title="בקשת זמן נוסף"
                    explanation="מעבר לשעות המסלול · הלקוח מאשר לפני שמחויב."
                  />
                )}
                {mayCancel && (
                  <NavRow
                    href={`${visitHref(visit.id)}?step=cancel`}
                    title="ביטול הביקור"
                    explanation="הסיבה נשמרת בביקור וביומן; הלקוח רואה שהביקור בוטל, לא את הסיבה."
                    danger
                  />
                )}
              </NavRows>
            )}

            {step === 'assign' && mayDispatch && technicians.length > 0 && (
              <>
                <FormCard
                  title="שיבוץ טכנאים"
                  description="סמנו את כל הטכנאים שיהיו בביקור. טכנאי שתסירו ממנו את הסימון יוסר מהביקור."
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
                <CancelLink href={visitHref(visit.id)} />
              </>
            )}

            {step === 'status' && (
              <>
                <FormCard
                  title="שינוי סטטוס הביקור"
                  description="בחרו את המצב החדש. אם המעבר אינו אפשרי, תופיע הודעה שמסבירה למה."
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
                  <SubmitButton label="שמירת המצב" />
                </FormCard>
                <CancelLink href={visitHref(visit.id)} />
              </>
            )}

            {step === 'overage' && (
              <>
                {mayRaiseOverage && <RaiseOverageForm kind="visit" sourceId={visit.id} />}
                <CancelLink href={visitHref(visit.id)} />
              </>
            )}

            {step === 'cancel' && mayCancel && (
              <>
                <FormCard
                  title="ביטול הביקור"
                  description="המשרד יכול לבטל ביקור בכל עת. הסיבה נשמרת בביקור ומופיעה בו וביומן הפעולות; הלקוח רואה שהביקור בוטל, לא את הסיבה."
                  action={cancel}
                >
                  <HiddenField name="visit_id" value={visit.id} />
                  <TextAreaField name="reason" label="סיבת הביטול" rows={2} />
                  <SubmitButton label="ביטול הביקור" tone="danger" />
                </FormCard>
                <CancelLink href={visitHref(visit.id)} />
              </>
            )}
          </Section>
        )}

        <SurchargesSection
          kind="visit"
          sourceId={visit.id}
          back={`/scheduling/${visit.id}`}
          actor={actor}
          isOwnWork
          step={step}
        />
      </>
    );
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }
}

/**
 * תחזוקה מונעת on the visit (round 2d part 2, decision 8): one table of the
 * cycles that reached it, still-due rows first, each marked row with who and
 * when — and "נמצא ליקוי" where the checklist found one.
 */
function MaintenanceSection({
  due,
  done,
}: {
  due: readonly MaintenanceDueEntry[];
  done: readonly MaintenanceDoneEntry[];
}) {
  if (due.length === 0 && done.length === 0) {
    return (
      <Card>
        <p className="text-sm text-muted">אין בדיקות תחזוקה שמועדן הגיע בביקור הזה.</p>
      </Card>
    );
  }

  interface MaintenanceRow {
    key: string;
    label: string;
    quantity: number;
    due_date: string;
    state: 'overdue' | 'due' | 'done';
    detail: string | null;
  }

  const rows: MaintenanceRow[] = [
    ...due.map((entry) => ({
      key: `due:${entry.plan_row_id}`,
      label: entry.equipment_label,
      quantity: entry.quantity,
      due_date: entry.due_date,
      state: entry.overdue ? ('overdue' as const) : ('due' as const),
      detail:
        MAINTENANCE_FREQUENCY_LABELS[entry.frequency_months] ??
        `כל ${String(entry.frequency_months)} חודשים`,
    })),
    ...done.map((entry) => ({
      key: `done:${entry.plan_row_id}`,
      label: entry.equipment_label,
      quantity: entry.quantity,
      due_date: entry.due_date,
      state: 'done' as const,
      detail: `בוצע ${formatInstant(entry.completed_at)}${
        entry.completed_by_name === null ? '' : ` · ${entry.completed_by_name}`
      }${entry.found_defect ? ' · נמצא ליקוי' : ''}`,
    })),
  ];

  const columns: readonly Column<MaintenanceRow>[] = [
    { header: 'ציוד', cell: (row) => row.label },
    { header: 'כמות', cell: (row) => String(row.quantity) },
    { header: 'מועד', cell: (row) => formatDateLong(row.due_date) },
    {
      header: 'מצב',
      cell: (row) =>
        row.state === 'done' ? (
          <Badge label="בוצע" tone="positive" />
        ) : row.state === 'overdue' ? (
          <Badge label="באיחור" tone="danger" />
        ) : (
          <Badge label="הגיע מועד" tone="warning" />
        ),
    },
    { header: 'פרטים', cell: (row) => row.detail ?? '—' },
  ];

  return <DataTable columns={columns} rows={rows} rowKey={(row) => row.key} empty="" />;
}

interface ItemRow {
  key: string;
  label: string;
  result: ChecklistItemResult | null;
  note: string | null;
}

/**
 * The visit's own items, each with what the visit recorded for it, in order.
 * The copy taken when the checklist was opened — never the template as edited
 * since (simulated work day, 2026-09-24).
 */
function itemRows(instance: ChecklistInstance): ItemRow[] {
  const items = instance.items;
  const recorded = Object.keys(instance.results);
  const keys = [
    ...items.map((item) => item.key),
    ...recorded.filter((key) => !items.some((item) => item.key === key)),
  ];
  return keys.map((key) => {
    const entry = instance.results[key];
    const label = items.find((item) => item.key === key)?.label ?? key;
    return { key, label, result: entry?.result ?? null, note: entry?.note ?? null };
  });
}

function resultLabel(result: ChecklistItemResult | null): string {
  return result === null ? 'טרם נבדק' : CHECKLIST_RESULT_LABELS[result];
}

function ChecklistSection({
  visitId,
  checklists,
  templates,
  mayFill,
  step,
}: {
  visitId: string;
  checklists: ChecklistInstance[] | null;
  templates: ChecklistTemplate[];
  mayFill: boolean;
  /** The page's open step, or null: each form here waits behind its row. */
  step: string | null;
}) {
  if (checklists === null) {
    return (
      <Card>
        <p className="text-sm text-muted">אין לך הרשאה לקרוא בדיקות תחזוקה.</p>
      </Card>
    );
  }

  const opened = new Set(checklists.map((instance) => instance.template_id));
  const openable = templates.filter((template) => template.is_active && !opened.has(template.id));

  const itemColumns: readonly Column<ItemRow>[] = [
    { header: 'סעיף', cell: (row) => row.label },
    {
      header: 'ביצוע',
      cell: (row) => (
        <StatusBadge status={row.result ?? 'not_checked'} label={resultLabel(row.result)} />
      ),
    },
    { header: 'תוצאה / הערה', cell: (row) => row.note ?? '—' },
  ];

  return (
    <div className="space-y-4">
      {checklists.length === 0 && (
        <Card>
          <p className="text-sm text-muted">לא נפתחו בדיקות תחזוקה בביקור הזה.</p>
        </Card>
      )}

      {checklists.map((instance) => {
        const rows = itemRows(instance);
        const done = rows.filter((row) => row.result !== null).length;

        return (
          <div key={instance.id} className="space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-base font-semibold">{instance.template_name}</h3>
              <span className="text-xs text-muted">
                {String(done)} מתוך {String(rows.length)} סעיפים סומנו · גרסה{' '}
                {String(instance.version)}
                {instance.completed_at === null
                  ? ''
                  : ` · הושלמה ${formatInstant(instance.completed_at)}`}
              </span>
            </div>

            <DataTable
              columns={itemColumns}
              rows={rows}
              rowKey={(row) => row.key}
              empty="לתבנית זו אין סעיפים."
            />

            {mayFill && rows.length > 0 && step === null && (
              <NavRows>
                <NavRow
                  href={`${visitHref(visitId)}?step=checklist-${instance.template_id}`}
                  title="סימון סעיפים"
                  explanation="נשלחים רק הסעיפים שיסומנו; השאר נשארים כפי שהם."
                />
              </NavRows>
            )}

            {mayFill && rows.length > 0 && step === `checklist-${instance.template_id}` && (
              <>
                <FormCard
                  title="סימון סעיפים"
                  description="נשלחים רק הסעיפים שסומנו כאן; השאר נשארים כפי שהם. „לא רלוונטי” עם הערה הוא הדרך לרשום סעיף שלא בוצע ולמה."
                  action={recordChecklist}
                >
                  <HiddenField name="visit_id" value={visitId} />
                  <HiddenField name="template_id" value={instance.template_id} />
                  <HiddenField name="expected_version" value={String(instance.version)} />
                  <HiddenField name="step" value={`checklist-${instance.template_id}`} />
                  {rows.map((row) => (
                    <div
                      key={row.key}
                      className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_12rem_minmax(0,1fr)] sm:items-end"
                    >
                      <div className="text-sm">{row.label}</div>
                      <SelectField
                        name={`result:${row.key}`}
                        label="ביצוע"
                        defaultValue={row.result ?? NO_RESULT}
                        options={[
                          { value: NO_RESULT, label: 'ללא שינוי' },
                          ...CHECKLIST_ITEM_RESULTS.map((value) => ({
                            value,
                            label: CHECKLIST_RESULT_LABELS[value],
                          })),
                        ]}
                      />
                      <TextField
                        name={`note:${row.key}`}
                        label="תוצאה / הערה"
                        defaultValue={row.note ?? ''}
                      />
                    </div>
                  ))}
                  <SubmitButton label="שמירת הסימונים" />
                </FormCard>
                <CancelLink href={visitHref(visitId)} />
              </>
            )}
          </div>
        );
      })}

      {mayFill && openable.length > 0 && step === null && (
        <NavRows>
          <NavRow
            href={`${visitHref(visitId)}?step=checklist-new`}
            title="פתיחת בדיקות תחזוקה בביקור"
            explanation="בוחרים תבנית; הסעיפים שלה יופיעו כאן למילוי, כל אחד בנפרד."
          />
        </NavRows>
      )}

      {mayFill && openable.length > 0 && step === 'checklist-new' && (
        <>
          <FormCard
            title="פתיחת בדיקות תחזוקה בביקור"
            description="בוחרים תבנית; הסעיפים שלה יופיעו כאן למילוי, כל אחד בנפרד."
            action={recordChecklist}
          >
            <HiddenField name="visit_id" value={visitId} />
            <HiddenField name="expected_version" value="" />
            <HiddenField name="step" value="checklist-new" />
            <SelectField
              name="template_id"
              label="תבנית"
              required
              options={openable.map((template) => ({
                value: template.id,
                label: `${template.name} · ${String(template.items.length)} סעיפים`,
              }))}
            />
            <SubmitButton label="פתיחה" />
          </FormCard>
          <CancelLink href={visitHref(visitId)} />
        </>
      )}
    </div>
  );
}
