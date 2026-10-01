import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  assignSos,
  claimSos,
  closeSos,
  escalateSos,
  getSos,
  listEmployees,
  markSosArrived,
  updateSosStatus,
} from '@argaman/api-client';
import type { SosEvent } from '@argaman/api-client';
import { canRaiseOverage } from '@argaman/client-core';
import {
  SOS_BILLING_STATUS_LABELS,
  SOS_STATUSES,
  hebrewCount,
  isSosClosed,
} from '@argaman/shared-types';
import type { SosStatus } from '@argaman/shared-types';

import {
  Badge,
  CancelLink,
  Card,
  DataTable,
  DateTimeField,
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
import { CollapsedSection, NavRow, NavRows } from '@/components/entity-ui';
import { RaiseOverageForm } from '@/components/raise-overage-form';
import { SosTestCallNotice } from '@/components/sos-test-call-notice';
import { SurchargesSection } from '@/components/surcharges-section';
import type { Column } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { decideSosBillingAction, markSosDepartedAction } from '@/lib/catalog-work-actions';
import { formatInstant, formatMinutes, orDash } from '@/lib/format';
import { optionalTextField, runAction, textField, withDone, withError } from '@/lib/forms';
import { SOS_STATUS_LABELS, labelFor } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * One emergency call, in the round-2c entity language: the facts, the folded
 * journal, and rows that each open one step (`?step=…`) with one form —
 * never a wall of open forms (principle 7).
 *
 * The escalation journal is the point of the screen. An SOS is the one flow
 * where the question afterwards is always "when did somebody know", and the
 * log answers it line by line: raised, reminded, escalated, claimed, resolved.
 * The reminders are said once — how many, and when the last one went — and
 * every other event keeps its own row; nothing is dropped from the record.
 *
 * Arrival is stamped separately from status because it is not a state. Section
 * 3 of the state machines has no arrived state, and yet the three-hour
 * commitment is measured against the moment somebody got there.
 */

/**
 * The escalation log's own event vocabulary.
 *
 * Local rather than in the shared labels: these are the values of
 * `sos_escalation_log.event_type`, which no other screen reads.
 */
const SOS_EVENT_LABELS: Readonly<Record<string, string>> = {
  created: 'הקריאה נפתחה',
  reminder_sent: 'נשלחה תזכורת',
  escalated_by_technician: 'הוסלמה על ידי הטכנאי',
  claimed: 'נלקחה על ידי טכנאי',
  resolved: 'הקריאה נסגרה',
  assigned: 'שויך טכנאי',
  manual_handling_required: 'התזכורות הופסקו — דורשת טיפול ידני',
  closed_without_service: 'נסגרה מנהלית ללא ביצוע',
  departed: 'הטכנאי יצא מהסניף',
  billing_decided: 'החלטת הנהלה על החיוב',
};

function sosHref(id: string): string {
  return `/sos/${id}`;
}

/** The steps of the actions section; `bill`/`waive` belong to the billing card. */
const ACTION_STEPS: readonly string[] = [
  'assign',
  'claim',
  'arrive',
  'depart',
  'escalate',
  'status',
  'overage',
  'close',
];

/**
 * Routing an emergency by hand.
 *
 * For a call raised at a site with no visit history, which is created
 * unassigned rather than refused, and for one that reached the wrong person.
 * Not a status change: the call is already open and its clock is already
 * running — what was missing is a name.
 */
async function assign(formData: FormData) {
  'use server';

  const id = textField(formData, 'sos_id');

  const failure = await runAction(async () => {
    await assignSos(serverApiClient(), id, {
      assigned_employee_id: textField(formData, 'assigned_employee_id'),
      note: optionalTextField(formData, 'note'),
    });
  });

  revalidatePath(sosHref(id));

  if (failure !== null) redirect(withError(`${sosHref(id)}?step=assign`, failure));
  redirect(withDone(sosHref(id)));
}

async function claim(formData: FormData) {
  'use server';

  const id = textField(formData, 'sos_id');
  const failure = await runAction(async () => {
    await claimSos(serverApiClient(), id);
  });

  revalidatePath(sosHref(id));

  if (failure !== null) redirect(withError(`${sosHref(id)}?step=claim`, failure));
  redirect(withDone(sosHref(id)));
}

async function escalate(formData: FormData) {
  'use server';

  const id = textField(formData, 'sos_id');
  const failure = await runAction(async () => {
    await escalateSos(serverApiClient(), id, { reason: optionalTextField(formData, 'reason') });
  });

  revalidatePath(sosHref(id));

  if (failure !== null) redirect(withError(`${sosHref(id)}?step=escalate`, failure));
  redirect(withDone(sosHref(id)));
}

async function markArrived(formData: FormData) {
  'use server';

  const id = textField(formData, 'sos_id');
  const failure = await runAction(async () => {
    await markSosArrived(serverApiClient(), id);
  });

  revalidatePath(sosHref(id));

  if (failure !== null) redirect(withError(`${sosHref(id)}?step=arrive`, failure));
  redirect(withDone(sosHref(id)));
}

/**
 * Closing the call without service, with a reason (DECISIONS.md sections 30
 * and 33).
 *
 * Management may close any call not yet closed — including one nobody took.
 * It ends as "closed administratively without service", never as handled;
 * the reason, who and when are kept, and a missed arrival target stays on
 * the record. Nothing is billed.
 */
async function close(formData: FormData) {
  'use server';

  const id = textField(formData, 'sos_id');
  const expected = textField(formData, 'expected_version');

  const failure = await runAction(async () => {
    await closeSos(serverApiClient(), id, {
      reason: textField(formData, 'reason'),
      expected_version: expected === '' ? null : Number(expected),
    });
  });

  revalidatePath(sosHref(id));

  if (failure !== null) redirect(withError(`${sosHref(id)}?step=close`, failure));
  redirect(withDone(sosHref(id)));
}

async function changeStatus(formData: FormData) {
  'use server';

  const id = textField(formData, 'sos_id');
  const expected = textField(formData, 'expected_version');

  const failure = await runAction(async () => {
    await updateSosStatus(serverApiClient(), id, {
      status: textField(formData, 'status') as SosStatus,
      note: optionalTextField(formData, 'note'),
      expected_version: expected === '' ? null : Number(expected),
    });
  });

  revalidatePath(sosHref(id));

  if (failure !== null) redirect(withError(`${sosHref(id)}?step=status`, failure));
  redirect(withDone(sosHref(id)));
}

export default async function SosDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; done?: string; step?: string }>;
}) {
  const { id } = await params;
  const { error, done, step: stepParam } = await searchParams;
  const step = stepParam === undefined || stepParam === '' ? null : stepParam;

  try {
    const client = serverApiClient();
    const [call, employees, actor] = await Promise.all([
      getSos(client, id),
      // Any active technician, senior included: an emergency at a site nobody
      // has visited is routed by a person choosing, not by a rule.
      listEmployees(client).catch(() => []),
      currentActor(),
    ]);

    // Own work on an SOS is the call the person is handling: assigned to it,
    // claimed it, or had it escalated to them — the same test the server runs.
    const mayRaiseOverage = canRaiseOverage(actor, {
      isOwnWork:
        actor !== null &&
        [
          call.assigned_employee_id,
          call.claimed_by_employee_id,
          call.escalated_to_employee_id,
        ].includes(actor.id),
    });

    const late =
      !isSosClosed(call.status) && new Date(call.arrival_target_at).getTime() < Date.now();

    // The same test the server runs: management any call still open, anybody
    // else only the call they are working now.
    const currentHandler = call.escalated_to_employee_id ?? call.claimed_by_employee_id;
    const mayClose =
      !isSosClosed(call.status) &&
      (hasRole(actor, ['owner_admin']) || (actor !== null && actor.id === currentHandler));
    const manual = call.manual_handling_required_at ?? null;
    const mayDepart =
      call.technician_arrived_at !== null &&
      call.technician_departed_at == null &&
      !isSosClosed(call.status);

    const here = sosHref(call.id);
    const stepHref = (name: string) => `${here}?step=${name}`;

    // The technician choice, closed and grouped (principle 2): the regular
    // technicians, then the seniors an escalation would go to anyway.
    const technicianGroups = [
      {
        label: 'טכנאים',
        options: employees
          .filter((employee) => employee.role === 'technician')
          .map((employee) => ({ value: employee.id, label: employee.full_name })),
      },
      {
        label: 'טכנאים בכירים',
        options: employees
          .filter((employee) => employee.role === 'senior_technician')
          .map((employee) => ({ value: employee.id, label: employee.full_name })),
      },
    ].filter((group) => group.options.length > 0);

    // The journal, reminders said once: how many went out and when the last
    // one did; every other event keeps its own row. Nothing leaves the data.
    const reminders = call.events.filter((event) => event.event_type === 'reminder_sent');
    const lastReminder = reminders[reminders.length - 1] ?? null;
    const substantial = call.events.filter((event) => event.event_type !== 'reminder_sent');

    const eventColumns: readonly Column<SosEvent>[] = [
      { header: 'מתי', cell: (event) => formatInstant(event.occurred_at) },
      { header: 'האירוע', cell: (event) => labelFor(SOS_EVENT_LABELS, event.event_type) },
      {
        header: 'מסטטוס',
        cell: (event) =>
          event.previous_state === null ? '—' : labelFor(SOS_STATUS_LABELS, event.previous_state),
      },
      {
        header: 'לסטטוס',
        cell: (event) =>
          event.new_state === null ? '—' : labelFor(SOS_STATUS_LABELS, event.new_state),
      },
      { header: 'פירוט', cell: (event) => orDash(event.detail) },
    ];

    return (
      <>
        <PageHeader
          title={`קריאת חירום · ${call.site_name}`}
          backHref="/sos"
          backLabel="חזרה לקריאות החירום"
          actions={<StatusBadge status={call.status} label={SOS_STATUS_LABELS[call.status]} />}
        />

        <FormError code={error} />
        <FormSuccess message={done === '1' ? 'הפעולה בוצעה.' : undefined} />

        <SosTestCallNotice testMode={call.test_mode} />

        {manual !== null && !isSosClosed(call.status) && (
          <p className="rounded-md bg-tint p-3 text-sm text-warn-text">
            <Badge label="דורשת טיפול ידני" tone="danger" /> אף אחד לא לקח את הקריאה שלוש שעות אחרי
            יעד ההגעה, והתזכורות הופסקו ב־{formatInstant(manual)}. יש לשייך טכנאי, או לסגור את
            הקריאה עם סיבה.
          </p>
        )}

        <Card>
          <FieldGrid>
            <Field label="נפתחה" value={formatInstant(call.requested_at)} />
            <Field
              label="תחילת ההתחייבות"
              value={
                call.commitment_starts_at === undefined ||
                call.commitment_starts_at === call.requested_at
                  ? 'מרגע הפתיחה'
                  : `${formatInstant(call.commitment_starts_at)} — נפתחה מחוץ לחלון השירות של הסניף`
              }
            />
            <Field
              label="יעד הגעה"
              value={
                <>
                  {formatInstant(call.arrival_target_at)}
                  {late && (
                    <>
                      {' '}
                      <Badge label="חלף היעד" tone="danger" />
                    </>
                  )}
                </>
              }
            />
            <Field label="הגעה בפועל" value={formatInstant(call.technician_arrived_at)} />
            <Field
              label="יציאה מהסניף"
              value={
                call.technician_departed_at == null
                  ? '—'
                  : `${formatInstant(call.technician_departed_at)}${
                      call.departure_source === 'management'
                        ? ` · נקבע בהחלטת הנהלה (${orDash(call.departure_recorded_by_name ?? null)})`
                        : ''
                    }`
              }
            />
            {call.sos_trigger_reason_name != null && (
              <Field label="סיבת הקריאה" value={call.sos_trigger_reason_name} />
            )}
            {/* The treatment stage (finding 4, 2026-10-01): management
                reads what the handler documented, never writes it. */}
            {call.treated_at != null && (
              <Field
                label={call.treatment_completed === true ? 'הטיפול — טופל' : 'הטיפול — לא הושלם'}
                value={`${formatInstant(call.treated_at)}${
                  call.treated_by_name == null ? '' : ` · ${call.treated_by_name}`
                }`}
              />
            )}
            {call.treatment_note != null && <Field label="מה טופל" value={call.treatment_note} />}
            {call.treatment_incomplete_reason != null && (
              <Field label="סיבת אי-ההשלמה" value={call.treatment_incomplete_reason} />
            )}
            {call.billing_status !== undefined && call.billing_status !== 'not_applicable' && (
              <Field
                label="חיוב"
                value={
                  <Badge
                    label={SOS_BILLING_STATUS_LABELS[call.billing_status] ?? call.billing_status}
                    tone={
                      call.billing_status === 'awaiting_management_decision' ? 'warning' : 'neutral'
                    }
                  />
                }
              />
            )}
            <Field label="נלקחה" value={formatInstant(call.claimed_at)} />
            <Field label="יציאה לדרך" value={formatInstant(call.en_route_at)} />
            <Field label="הוסלמה" value={formatInstant(call.escalated_at)} />
            <Field label="נסגרה" value={formatInstant(call.resolved_at)} />
            <Field
              label="הגעה באיחור"
              value={
                call.compensation_due ? <Badge label="כן — לידיעת ההנהלה" tone="warning" /> : '—'
              }
            />
            <Field
              label="הסניף"
              value={<RowLink href={`/customers/${call.site_id}`} label="כרטיס הסניף" />}
            />
          </FieldGrid>

          {call.description !== null && (
            <p className="mt-4 text-sm whitespace-pre-wrap">{call.description}</p>
          )}

          {call.compensation_due && (
            <p className="mt-4 text-sm text-muted">
              הטכנאי הגיע אחרי יעד ההגעה. הסימון הוא דיווח להנהלה בלבד: אין פיצוי ללקוח, והחיוב אינו
              משתנה.
            </p>
          )}
        </Card>

        {call.status === 'closed_without_service' && (
          <Card>
            <FieldGrid>
              <Field label="נסגרה מנהלית" value={formatInstant(call.closed_at ?? null)} />
              <Field label="על ידי" value={orDash(call.closed_by_name ?? null)} />
              <Field label="הסיבה" value={orDash(call.closure_reason ?? null)} />
              <Field
                label="יעד ההגעה"
                value={
                  call.arrival_target_missed === true ? (
                    <Badge label="הוחמץ — נשאר רשום" tone="danger" />
                  ) : (
                    'לא הוחמץ'
                  )
                }
              />
            </FieldGrid>
            <p className="mt-3 text-sm text-muted">
              קריאה שנסגרה מנהלית לא טופלה בשטח: אין לה חיוב, ואין בה זמן עבודה או הגעה.
            </p>
          </Card>
        )}

        {call.billing_status === 'awaiting_management_decision' && (
          <Card>
            <p className="text-sm">
              <Badge label="ממתינה להחלטת הנהלה" tone="warning" /> הקריאה נסגרה בלי חתימת יציאה,
              ולכן אינה מחויבת לבד. הזמנים שנרשמו: הגעה ב־
              {formatInstant(call.technician_arrived_at)}, סגירה ב־{formatInstant(call.resolved_at)}
              {call.technician_arrived_at !== null && call.resolved_at !== null
                ? ` — ${formatMinutes(
                    Math.round(
                      (new Date(call.resolved_at).getTime() -
                        new Date(call.technician_arrived_at).getTime()) /
                        60_000,
                    ),
                  )} בין ההגעה לסגירה`
                : ''}
              . שעת הסגירה היא פעולה מנהלית ואינה נחשבת זמן עבודה.
            </p>
            {hasRole(actor, ['owner_admin']) && (
              <div className="mt-3 space-y-3">
                {step === null && (
                  <NavRows>
                    <NavRow
                      href={stepHref('bill')}
                      title="חיוב עד מועד יציאה"
                      explanation="קביעת המועד שממנו מחושב החיוב, בין ההגעה לסגירה."
                    />
                    <NavRow
                      href={stepHref('waive')}
                      title="ללא חיוב"
                      explanation="הקריאה לא תחויב. הסיבה נרשמת ביומן ובמעקב השינויים."
                      danger
                    />
                  </NavRows>
                )}
                {step === 'bill' && (
                  <>
                    <FormCard
                      title="חיוב עד מועד יציאה"
                      description="המועד שממנו מחושב החיוב: בין ההגעה לסגירה, שעון ישראל. החיוב מופק מיד, בתעריף של הקריאה."
                      action={decideSosBillingAction}
                    >
                      <HiddenField name="back" value={here} />
                      <HiddenField name="sos_id" value={call.id} />
                      <HiddenField name="decision" value="bill" />
                      <DateTimeField
                        name="departed_at_local"
                        label="מועד היציאה"
                        hint="שעון ישראל"
                      />
                      <TextAreaField name="reason" label="על מה ההחלטה מבוססת" required rows={2} />
                      <SubmitButton label="חיוב עד המועד הזה" />
                    </FormCard>
                    <CancelLink href={here} />
                  </>
                )}
                {step === 'waive' && (
                  <>
                    <FormCard
                      title="ללא חיוב"
                      description="הקריאה לא תחויב. הסיבה נרשמת ביומן הקריאה ובמעקב השינויים."
                      action={decideSosBillingAction}
                    >
                      <HiddenField name="back" value={here} />
                      <HiddenField name="sos_id" value={call.id} />
                      <HiddenField name="decision" value="waive" />
                      <TextAreaField name="reason" label="הסיבה" required rows={2} />
                      <SubmitButton label="החלטה: ללא חיוב" tone="danger" />
                    </FormCard>
                    <CancelLink href={here} />
                  </>
                )}
              </div>
            )}
          </Card>
        )}

        <CollapsedSection summary={`יומן אירועים (${String(call.events.length)})`}>
          <div className="space-y-2 py-1.5">
            <p className="text-xs text-muted">מה קרה, ומתי. היומן אינו ניתן לעריכה.</p>
            {reminders.length > 0 && (
              <p className="text-sm">
                {reminders.length === 1
                  ? `נשלחה תזכורת אחת, ב־${formatInstant(lastReminder?.occurred_at)}`
                  : `נשלחו ${hebrewCount(reminders.length, 'תזכורת אחת', 'תזכורות')}, האחרונה ${formatInstant(lastReminder?.occurred_at)}`}
              </p>
            )}
            <DataTable
              columns={eventColumns}
              rows={substantial}
              rowKey={(event) => `${event.occurred_at}-${event.event_type}`}
              empty="אין רישומים ליומן הזה."
            />
          </div>
        </CollapsedSection>

        {/* The actions: rows while nothing is open, the one open step's form
            otherwise. While a billing or surcharge step is open, the whole
            section steps aside — one thing at a time. */}
        {(step === null || ACTION_STEPS.includes(step)) && (
          <Section title="פעולות">
            {step === null && (
              <NavRows>
                {!isSosClosed(call.status) && (
                  <NavRow
                    href={stepHref('assign')}
                    title={call.assigned_employee_id === null ? 'שיוך טכנאי' : 'שיוך מחדש'}
                    explanation={
                      call.assigned_employee_id === null
                        ? 'הקריאה נפתחה בלי טכנאי. בחרו מי יוצא.'
                        : 'העברת הקריאה לטכנאי אחר. אינה מחליפה לקיחה או הסלמה.'
                    }
                  />
                )}
                <NavRow
                  href={stepHref('claim')}
                  title="לקיחת הקריאה"
                  explanation="הטכנאי שלוקח את הקריאה הופך לאחראי עליה."
                />
                <NavRow
                  href={stepHref('arrive')}
                  title="רישום הגעה"
                  explanation="שעת ההגעה נרשמת ברגע האישור, ונמדדת מול יעד שלוש השעות."
                />
                {mayDepart && (
                  <NavRow
                    href={stepHref('depart')}
                    title="רישום יציאה"
                    explanation="שעת היציאה נרשמת ברגע האישור. החיוב נמדד מההגעה עד היציאה."
                  />
                )}
                <NavRow
                  href={stepHref('escalate')}
                  title="הסלמה"
                  explanation="העברת הקריאה לטכנאי בכיר, עם סיבה ליומן."
                />
                <NavRow
                  href={stepHref('status')}
                  title="שינוי סטטוס"
                  explanation="בחירת המצב החדש. מעבר שאינו אפשרי יוסבר."
                />
                {mayRaiseOverage && (
                  <NavRow
                    href={stepHref('overage')}
                    title="בקשת זמן נוסף"
                    explanation="מעבר לשעות המסלול · הלקוח מאשר לפני שמחויב."
                  />
                )}
                {mayClose && (
                  <NavRow
                    href={stepHref('close')}
                    title="סגירה מנהלית ללא ביצוע"
                    explanation="לקריאה שלא תטופל בשטח. הסיבה חובה, והקריאה לא תחויב."
                    danger
                  />
                )}
              </NavRows>
            )}

            {step === 'assign' && !isSosClosed(call.status) && (
              <>
                <FormCard
                  title={call.assigned_employee_id === null ? 'שיוך טכנאי' : 'שיוך מחדש'}
                  description={
                    call.assigned_employee_id === null
                      ? 'הקריאה נפתחה בלי טכנאי, כי בסניף עוד לא היה ביקור. בחרו מי יוצא.'
                      : 'העברת הקריאה לטכנאי אחר. אינה מחליפה לקיחה או הסלמה.'
                  }
                  action={assign}
                >
                  <HiddenField name="sos_id" value={call.id} />
                  <SelectField
                    name="assigned_employee_id"
                    label="טכנאי"
                    required
                    options={[{ value: '', label: 'בחרו טכנאי' }]}
                    groups={technicianGroups}
                  />
                  <TextAreaField name="note" label="הערה ליומן" rows={2} />
                  <SubmitButton label="שיוך" />
                </FormCard>
                <CancelLink href={here} />
              </>
            )}

            {step === 'claim' && (
              <>
                <FormCard
                  title="לקיחת הקריאה"
                  description="הטכנאי שלוקח את הקריאה הופך לאחראי עליה."
                  action={claim}
                >
                  <HiddenField name="sos_id" value={call.id} />
                  <SubmitButton label="לקיחה" />
                </FormCard>
                <CancelLink href={here} />
              </>
            )}

            {step === 'arrive' && (
              <>
                <FormCard
                  title="רישום הגעה"
                  description="שעת ההגעה נרשמת אוטומטית ברגע הלחיצה, ונמדדת מול יעד שלוש השעות."
                  action={markArrived}
                >
                  <HiddenField name="sos_id" value={call.id} />
                  <SubmitButton label="הגעתי לסניף" />
                </FormCard>
                <CancelLink href={here} />
              </>
            )}

            {step === 'depart' && mayDepart && (
              <>
                <FormCard
                  title="רישום יציאה"
                  description="שעת היציאה נרשמת ברגע הלחיצה. החיוב נמדד מההגעה עד היציאה; סגירת הקריאה אינה מחייבת."
                  action={markSosDepartedAction}
                >
                  <HiddenField name="back" value={here} />
                  <HiddenField name="sos_id" value={call.id} />
                  <SubmitButton label="יצאתי מהסניף" />
                </FormCard>
                <CancelLink href={here} />
              </>
            )}

            {step === 'escalate' && (
              <>
                <FormCard title="הסלמה" description="העברת הקריאה לטכנאי בכיר." action={escalate}>
                  <HiddenField name="sos_id" value={call.id} />
                  <TextAreaField name="reason" label="סיבת ההסלמה" rows={2} />
                  <SubmitButton label="הסלמה" tone="danger" />
                </FormCard>
                <CancelLink href={here} />
              </>
            )}

            {step === 'status' && (
              <>
                <FormCard
                  title="שינוי סטטוס"
                  description="אם המעבר אינו אפשרי, תופיע הודעה שמסבירה למה."
                  action={changeStatus}
                >
                  <HiddenField name="sos_id" value={call.id} />
                  <HiddenField name="expected_version" value={String(call.version)} />
                  <SelectField
                    name="status"
                    label="סטטוס חדש"
                    required
                    defaultValue={call.status}
                    options={SOS_STATUSES.filter((value) => value !== 'closed_without_service').map(
                      (value) => ({
                        value,
                        label: SOS_STATUS_LABELS[value],
                      }),
                    )}
                  />
                  <TextAreaField name="note" label="הערה ליומן" rows={2} />
                  <SubmitButton label="שמירת המצב" />
                </FormCard>
                <CancelLink href={here} />
              </>
            )}

            {step === 'overage' && (
              <>
                {mayRaiseOverage && <RaiseOverageForm kind="sos_request" sourceId={call.id} />}
                <CancelLink href={here} />
              </>
            )}

            {step === 'close' && mayClose && (
              <>
                <FormCard
                  title="סגירה מנהלית ללא ביצוע"
                  description="לקריאה שלא תטופל בשטח — כפילות, בוטלה על ידי הלקוח, טופלה בטלפון. הסיבה חובה ונרשמת ביומן. הקריאה לא תחויב, ואם יעד ההגעה כבר עבר — זה יישאר רשום."
                  action={close}
                >
                  <HiddenField name="sos_id" value={call.id} />
                  <HiddenField name="expected_version" value={String(call.version)} />
                  <TextAreaField name="reason" label="סיבת הסגירה" required rows={2} />
                  <SubmitButton label="סגירה מנהלית" tone="danger" />
                </FormCard>
                <CancelLink href={here} />
              </>
            )}
          </Section>
        )}

        <SurchargesSection
          kind="sos"
          sourceId={call.id}
          back={here}
          actor={actor}
          isOwnWork={
            actor !== null &&
            [
              call.assigned_employee_id,
              call.claimed_by_employee_id,
              call.escalated_to_employee_id,
            ].includes(actor.id)
          }
          step={step}
        />
      </>
    );
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }
}
