import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  addLeadNote,
  assignLead,
  changeLeadStage,
  createQuote,
  deleteLead,
  getLead,
  listEmployees,
  listServiceAreas,
  logLeadCall,
  scheduleLeadFollowUp,
  updateLead,
} from '@argaman/api-client';
import type { EmployeeSummary, LeadDetail } from '@argaman/api-client';
import { businessLocalToInstant, nextStagesFrom } from '@argaman/business-rules';
import { leadWizardParams } from '@argaman/client-core';
import {
  LEAD_ACTIVITY_LABELS,
  LEAD_CALL_OUTCOME_LABELS,
  LEAD_SOURCES,
  LEAD_SOURCE_LABELS,
  LEAD_STAGE_LABELS,
} from '@argaman/shared-types';
import type { IsoDate, LeadSource, LeadStage } from '@argaman/shared-types';

import {
  ActionRow,
  Badge,
  CancelLink,
  Card,
  ContactAction,
  DataTable,
  DateField,
  ErrorPanel,
  Field,
  FieldGrid,
  FormCard,
  FormError,
  FormSuccess,
  NumberField,
  PageHeader,
  PhoneLink,
  QuickAction,
  RowLink,
  Section,
  SelectField,
  ServiceAreaField,
  StatusBadge,
  SubmitButton,
  TextAreaField,
  TextField,
  Timeline,
} from '@/components/ui';
import { NavRow, NavRows } from '@/components/entity-ui';
import type { Column, TimelineEntry } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { QUOTE_OUTCOME_LABELS } from '@/lib/labels';
import {
  FOLLOW_UP_BUCKET_LABELS,
  emailHref,
  followUpPresets,
  followUpTone,
  telephoneHref,
  whatsAppHref,
} from '@/lib/crm';
import { formatInstant, formatMoney } from '@/lib/format';
import {
  booleanField,
  optionalMoneyField,
  optionalTextField,
  runAction,
  serviceAreaField,
  textField,
  withDone,
  withError,
} from '@/lib/forms';

export const dynamic = 'force-dynamic';

/**
 * One lead, in the round-2c entity language: the facts, then a guided flow
 * (principle 5) that starts from what actually happened on the telephone —
 * "נענה", "ביקש לחזור אליו", "לא נענה" — and walks to the natural next
 * question, so the lead always leaves the page with a dated follow-up and
 * stays in the "דורש טיפול" lists until somebody rings.
 *
 * Everything else is a row that opens one step (`?step=…`) with one form.
 * The one act that is not reversible — deletion — sits behind its own
 * confirmation step (`?delete=1`); nothing here deletes on a single click.
 *
 * Conversion is not on this page: since round 2b (DECISIONS.md §5 amended)
 * it is the customer set-up wizard, opened prefilled from the lead, and the
 * site is created with its plan at the wizard's finish.
 */

function leadHref(id: string): string {
  return `/crm/leads/${id}`;
}

/** The guided call flow's steps, and the rows of "עוד פעולות". */
const CALL_STEPS: readonly string[] = ['answered', 'call-back', 'no-answer', 'next'];
const MORE_STEPS: readonly string[] = ['assign', 'note', 'quote', 'edit', 'lose'];

function isSource(value: string): value is LeadSource {
  return (LEAD_SOURCES as readonly string[]).includes(value);
}

/**
 * The "מתי?" choice of the flow steps: the three presets, a typed date, or —
 * on the stage-and-follow-up step alone — leaving the follow-up as it is.
 *
 * A preset resolves here, on the server's clock in the business timezone; a
 * typed date means nine in the morning of that day, the office's own hour
 * for "get back to them".
 */
function followUpChoice(formData: FormData): { at: string | null } | 'invalid' {
  const choice = textField(formData, 'follow_up');
  if (choice === 'none') return { at: null };
  if (choice === 'custom') {
    const date = textField(formData, 'follow_up_date');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return 'invalid';
    return { at: businessLocalToInstant(date as IsoDate, 9).toISOString() };
  }
  const preset = followUpPresets(new Date()).find((entry) => entry.key === choice);
  return preset === undefined ? 'invalid' : { at: preset.at };
}

/**
 * "נענה": the call is written down — what was discussed, what was agreed —
 * and the flow moves on to the stage-and-follow-up step.
 */
async function answeredCall(formData: FormData) {
  'use server';

  const id = textField(formData, 'lead_id');
  const discussed = optionalTextField(formData, 'discussed');
  const agreed = optionalTextField(formData, 'agreed');
  // The API keeps one note per call; the two answers travel as its two lines.
  const note = [
    discussed === null ? null : `מה דובר: ${discussed}`,
    agreed === null ? null : `מה סוכם: ${agreed}`,
  ]
    .filter((line): line is string => line !== null)
    .join('\n');

  const failure = await runAction(async () => {
    await logLeadCall(serverApiClient(), id, {
      outcome: 'answered',
      note: note === '' ? null : note,
    });
  });

  revalidatePath(leadHref(id));

  if (failure !== null) redirect(withError(`${leadHref(id)}?step=answered`, failure));
  // The guided flow's next question: the stage, and when to follow up.
  redirect(withDone(`${leadHref(id)}?step=next`));
}

/** "ביקש לחזור אליו": when — and the lead leaves with a dated follow-up. */
async function callBack(formData: FormData) {
  'use server';

  const id = textField(formData, 'lead_id');
  const chosen = followUpChoice(formData);
  if (chosen === 'invalid')
    redirect(withError(`${leadHref(id)}?step=call-back`, 'VALIDATION_FAILED'));

  const failure = await runAction(async () => {
    await logLeadCall(serverApiClient(), id, {
      outcome: 'call_back',
      note: optionalTextField(formData, 'note'),
    });
    if (chosen.at !== null) {
      await scheduleLeadFollowUp(serverApiClient(), id, { at: chosen.at });
    }
  });

  revalidatePath(leadHref(id));

  if (failure !== null) redirect(withError(`${leadHref(id)}?step=call-back`, failure));
  redirect(withDone(leadHref(id)));
}

/** "לא נענה": when to try again — and the lead leaves with a dated follow-up. */
async function noAnswer(formData: FormData) {
  'use server';

  const id = textField(formData, 'lead_id');
  const chosen = followUpChoice(formData);
  if (chosen === 'invalid')
    redirect(withError(`${leadHref(id)}?step=no-answer`, 'VALIDATION_FAILED'));

  const failure = await runAction(async () => {
    await logLeadCall(serverApiClient(), id, {
      outcome: 'no_answer',
      note: optionalTextField(formData, 'note'),
    });
    if (chosen.at !== null) {
      await scheduleLeadFollowUp(serverApiClient(), id, { at: chosen.at });
    }
  });

  revalidatePath(leadHref(id));

  if (failure !== null) redirect(withError(`${leadHref(id)}?step=no-answer`, failure));
  redirect(withDone(leadHref(id)));
}

/**
 * The stage-and-follow-up step: an optional move along the pipeline, and an
 * optional new follow-up, saved together.
 */
async function nextStep(formData: FormData) {
  'use server';

  const id = textField(formData, 'lead_id');
  const stage = textField(formData, 'stage');
  const chosen = followUpChoice(formData);
  if (chosen === 'invalid') redirect(withError(`${leadHref(id)}?step=next`, 'VALIDATION_FAILED'));

  const failure = await runAction(async () => {
    if (stage !== '') {
      await changeLeadStage(serverApiClient(), id, {
        stage: stage as LeadStage,
        note: optionalTextField(formData, 'note'),
      });
    }
    if (chosen.at !== null) {
      await scheduleLeadFollowUp(serverApiClient(), id, { at: chosen.at });
    }
  });

  revalidatePath(leadHref(id));

  if (failure !== null) redirect(withError(`${leadHref(id)}?step=next`, failure));
  redirect(withDone(leadHref(id)));
}

/** "המעקב בוצע": `at: null` is how the API is told a follow-up was done. */
async function completeFollowUp(formData: FormData) {
  'use server';

  const id = textField(formData, 'lead_id');

  const failure = await runAction(async () => {
    await scheduleLeadFollowUp(serverApiClient(), id, { at: null });
  });

  revalidatePath(leadHref(id));

  if (failure !== null) redirect(withError(`${leadHref(id)}?step=next`, failure));
  redirect(withDone(leadHref(id)));
}

async function moveStage(formData: FormData) {
  'use server';

  const id = textField(formData, 'lead_id');

  const failure = await runAction(async () => {
    await changeLeadStage(serverApiClient(), id, {
      stage: textField(formData, 'stage') as LeadStage,
      lost_reason: optionalTextField(formData, 'lost_reason'),
      note: optionalTextField(formData, 'note'),
    });
  });

  revalidatePath(leadHref(id));

  if (failure !== null) redirect(withError(`${leadHref(id)}?step=lose`, failure));
  redirect(withDone(leadHref(id)));
}

async function addNote(formData: FormData) {
  'use server';

  const id = textField(formData, 'lead_id');

  const failure = await runAction(async () => {
    await addLeadNote(serverApiClient(), id, { body: textField(formData, 'body') });
  });

  revalidatePath(leadHref(id));

  if (failure !== null) redirect(withError(`${leadHref(id)}?step=note`, failure));
  redirect(withDone(leadHref(id)));
}

async function assign(formData: FormData) {
  'use server';

  const id = textField(formData, 'lead_id');

  const failure = await runAction(async () => {
    await assignLead(serverApiClient(), id, {
      assigned_employee_id: optionalTextField(formData, 'assigned_employee_id'),
    });
  });

  revalidatePath(leadHref(id));

  if (failure !== null) redirect(withError(`${leadHref(id)}?step=assign`, failure));
  redirect(withDone(leadHref(id)));
}

async function editDetails(formData: FormData) {
  'use server';

  const id = textField(formData, 'lead_id');
  const source = textField(formData, 'source');

  const failure = await runAction(async () => {
    await updateLead(serverApiClient(), id, {
      business_name: textField(formData, 'business_name'),
      contact_name: optionalTextField(formData, 'contact_name'),
      phone: optionalTextField(formData, 'phone'),
      email: optionalTextField(formData, 'email'),
      address: optionalTextField(formData, 'address'),
      service_area: serviceAreaField(formData, 'service_area'),
      source: isSource(source) ? source : 'other',
      notes: optionalTextField(formData, 'notes'),
      expected_version: Number(textField(formData, 'expected_version')),
    });
  });

  revalidatePath(leadHref(id));

  if (failure !== null) redirect(withError(`${leadHref(id)}?step=edit`, failure));
  redirect(withDone(leadHref(id)));
}

async function openQuote(formData: FormData) {
  'use server';

  const id = textField(formData, 'lead_id');

  const failure = await runAction(async () => {
    await createQuote(serverApiClient(), {
      lead_id: id,
      source: 'customer_requested',
      description: textField(formData, 'description'),
      is_standard: booleanField(formData, 'is_standard'),
      agreed_price: optionalMoneyField(formData, 'agreed_price'),
    });
  });

  revalidatePath(leadHref(id));

  if (failure !== null) redirect(withError(`${leadHref(id)}?step=quote`, failure));
  redirect(withDone(leadHref(id)));
}

async function remove(formData: FormData) {
  'use server';

  const id = textField(formData, 'lead_id');

  const failure = await runAction(async () => {
    await deleteLead(serverApiClient(), id);
  });

  revalidatePath('/crm/leads');

  if (failure !== null) redirect(withError(`${leadHref(id)}?delete=1`, failure));
  redirect('/crm/leads');
}

/** The outcome a call entry carries, in words. */
function callOutcomeLabel(value: unknown): string {
  const outcome =
    typeof value === 'object' && value !== null && 'outcome' in value ? String(value.outcome) : '';
  return (LEAD_CALL_OUTCOME_LABELS as Readonly<Record<string, string>>)[outcome] ?? 'שיחה';
}

function timelineEntries(lead: LeadDetail): TimelineEntry[] {
  return lead.activities.map((activity) => ({
    id: activity.id,
    title:
      activity.activity_type === 'call_logged'
        ? `שיחה · ${callOutcomeLabel(activity.new_value)}`
        : LEAD_ACTIVITY_LABELS[activity.activity_type],
    detail: describeChange(activity.previous_value, activity.new_value),
    body: activity.body,
    at: formatInstant(activity.occurred_at),
    who: activity.actor_name,
  }));
}

/**
 * What moved, in words.
 *
 * The timeline stores which fields changed rather than a copy of the record,
 * so this names them instead of printing JSON at somebody who is about to
 * telephone a customer. A change with nothing readable in it shows the act
 * alone, which is still the useful half.
 */
function describeChange(previous: unknown, next: unknown): string | null {
  if (typeof next !== 'object' || next === null) return null;

  const fields = Object.keys(next);
  if (fields.length === 0) return null;

  const stage = (next as { stage?: unknown }).stage;
  if (typeof stage === 'string') {
    const from = (previous as { stage?: unknown } | null)?.stage;
    const fromLabel =
      typeof from === 'string' ? (LEAD_STAGE_LABELS[from as LeadStage] ?? from) : null;
    const toLabel = LEAD_STAGE_LABELS[stage as LeadStage] ?? stage;
    return fromLabel === null ? toLabel : `${fromLabel} ← ${toLabel}`;
  }

  return fields.map((field) => FIELD_LABELS[field] ?? field).join(', ');
}

const FIELD_LABELS: Readonly<Record<string, string>> = {
  business_name: 'שם העסק',
  contact_name: 'איש קשר',
  phone: 'טלפון',
  email: 'דוא״ל',
  address: 'כתובת',
  service_area: 'אזור',
  source: 'מקור',
  notes: 'הערות',
  assigned_employee_id: 'אחראי',
  next_follow_up_at: 'מועד מעקב',
  lost_reason: 'סיבת סגירה',
  customer_id: 'לקוח',
  site_id: 'סניף',
  quote_id: 'הצעת מחיר',
};

/** The "מתי?" fields the three flow steps share: closed, with a typed date behind "תאריך אחר". */
function FollowUpFields({
  label,
  allowKeep,
}: {
  label: string;
  /** Adds "ללא מעקב חדש" — for the stage step, where a follow-up may already stand. */
  allowKeep?: boolean;
}) {
  return (
    <div className="group space-y-3">
      <SelectField
        name="follow_up"
        label={label}
        defaultValue="tomorrow"
        options={[
          { value: 'tomorrow', label: 'מחר בבוקר' },
          { value: 'today', label: 'היום אחר הצהריים' },
          { value: 'next_week', label: 'בעוד שבוע' },
          { value: 'custom', label: 'תאריך אחר' },
          ...(allowKeep === true ? [{ value: 'none', label: 'ללא מעקב חדש' }] : []),
        ]}
      />
      <div className="hidden group-has-[option[value=custom]:checked]:block">
        <DateField name="follow_up_date" label="התאריך" hint="המעקב ייקבע לבוקר אותו יום." />
      </div>
    </div>
  );
}

export default async function LeadPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; done?: string; step?: string; delete?: string }>;
}) {
  const { id } = await params;
  const { error, done, step: stepParam, delete: deleteParam } = await searchParams;
  const step = stepParam === undefined || stepParam === '' ? null : stepParam;
  const deleting = deleteParam === '1';

  const client = serverApiClient();
  const actor = await currentActor();
  const mayDelete = hasRole(actor, ['owner_admin']);

  let lead: LeadDetail;
  let employees: EmployeeSummary[] = [];
  let areas: string[] = [];

  try {
    const [detail, staff, areaList] = await Promise.all([
      getLead(client, id),
      listEmployees(client).catch(() => null),
      listServiceAreas(client).catch(() => []),
    ]);
    lead = detail;
    employees = staff ?? [];
    areas = areaList;
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }

  const nextStages = nextStagesFrom(lead.stage).filter((stage) => stage !== 'lost');
  const closed = lead.stage === 'won' || lead.stage === 'lost';
  const here = leadHref(lead.id);
  const stepHref = (name: string) => `${here}?step=${name}`;

  const quoteColumns: readonly Column<LeadDetail['quotes'][number]>[] = [
    {
      header: 'העבודה',
      cell: (quote) => <RowLink href={`/quotes/${quote.id}`} label={quote.description} />,
    },
    {
      header: 'תמחור',
      cell: (quote) =>
        quote.is_standard ? (
          <Badge label="לפי מחירון" tone="neutral" />
        ) : quote.management_approved_at === null ? (
          <Badge label="מחיר מיוחד · טרם אושר" tone="warning" />
        ) : (
          <Badge label="מחיר מיוחד · אושר" tone="positive" />
        ),
    },
    { header: 'סכום', cell: (quote) => formatMoney(quote.agreed_price), numeric: true },
    {
      header: 'תוצאה',
      cell: (quote) => (
        <StatusBadge
          status={quote.outcome}
          label={
            QUOTE_OUTCOME_LABELS[quote.outcome as keyof typeof QUOTE_OUTCOME_LABELS] ??
            quote.outcome
          }
        />
      ),
    },
    {
      header: 'חיוב',
      cell: (quote) => (quote.site_id === null ? 'לאחר המרה ללקוח' : 'ניתן לחיוב'),
    },
  ];

  return (
    <>
      <PageHeader
        title={lead.business_name}
        backHref="/crm/leads"
        backLabel="חזרה ללידים"
        actions={
          <ActionRow>
            <Badge label={LEAD_STAGE_LABELS[lead.stage]} tone={closed ? 'neutral' : 'info'} />
            <Badge
              label={
                lead.next_follow_up_at === null
                  ? FOLLOW_UP_BUCKET_LABELS['none']!
                  : `${FOLLOW_UP_BUCKET_LABELS[lead.follow_up_bucket] ?? ''} · ${formatInstant(lead.next_follow_up_at)}`
              }
              tone={followUpTone(lead.follow_up_bucket)}
            />
          </ActionRow>
        }
      />

      <FormError code={error} />
      <FormSuccess message={done === '1' ? 'הפעולה נרשמה.' : undefined} />

      <Card>
        <ActionRow>
          <ContactAction href={telephoneHref(lead.phone)} label="חיוג" />
          <ContactAction href={whatsAppHref(lead.phone)} label="וואטסאפ" />
          <ContactAction href={emailHref(lead.email)} label="דוא״ל" />
        </ActionRow>

        <div className="mt-4">
          <FieldGrid>
            <Field label="איש קשר" value={lead.contact_name ?? '—'} />
            <Field label="טלפון" value={<PhoneLink phone={lead.phone} />} />
            <Field label="דוא״ל" value={lead.email ?? '—'} />
            <Field label="כתובת" value={lead.address ?? '—'} />
            <Field label="אזור" value={lead.service_area ?? '—'} />
            <Field label="מקור" value={LEAD_SOURCE_LABELS[lead.source]} />
            <Field label="אחראי" value={lead.assigned_employee_name ?? 'ללא אחראי'} />
            <Field label="נפתח" value={formatInstant(lead.created_at)} />
            {lead.lost_reason === null ? null : (
              <Field label="סיבת סגירה" value={lead.lost_reason} />
            )}
          </FieldGrid>
        </div>

        {lead.notes === null ? null : (
          <p className="mt-4 text-sm whitespace-pre-wrap">{lead.notes}</p>
        )}
      </Card>

      {lead.converted_at !== null && (
        <Section title="הליד הזה כבר לקוח">
          <Card>
            <p className="text-sm">
              הומר ללקוח ב־{formatInstant(lead.converted_at)}. ההיסטוריה נשמרת כאן, והעבודה התפעולית
              מתנהלת מכרטיס הסניף.
            </p>
            <div className="mt-2">
              <RowLink href={`/customers/${lead.converted_site_id ?? ''}`} label="כרטיס הסניף" />
            </div>
          </Card>
        </Section>
      )}

      {/* The guided flow (principle 5): what happened on the call, then the
          natural next question. While a step of another section is open, the
          whole section steps aside — one thing at a time. */}
      {((step === null && !deleting) || CALL_STEPS.includes(step ?? '')) && (
        <Section
          title="תיעוד שיחה"
          description="בוחרים מה קרה בשיחה, וההמשך נפתח לבד. התאריך והשעה נרשמים מעצמם."
        >
          {step === null && !deleting && (
            <NavRows>
              <NavRow
                href={stepHref('answered')}
                title="נענה"
                explanation="תיעוד מה דובר ומה סוכם, ואז השלב והמעקב הבא."
              />
              <NavRow
                href={stepHref('call-back')}
                title="ביקש לחזור אליו"
                explanation="בוחרים מתי, והמעקב נקבע מיד."
              />
              <NavRow
                href={stepHref('no-answer')}
                title="לא נענה"
                explanation="בוחרים מתי לנסות שוב, והמעקב נקבע מיד."
              />
            </NavRows>
          )}

          {step === 'answered' && (
            <>
              <FormCard
                title="נענה — תיעוד השיחה"
                description="שני השדות לא חובה; מה שנכתב נשמר בהיסטוריית הליד."
                action={answeredCall}
              >
                <input type="hidden" name="lead_id" value={lead.id} />
                <TextAreaField name="discussed" label="מה דובר" rows={2} />
                <TextAreaField name="agreed" label="מה סוכם" rows={2} />
                <SubmitButton label="שמירה והמשך לשלב ולמעקב" />
              </FormCard>
              <CancelLink href={here} />
            </>
          )}

          {step === 'call-back' && (
            <>
              <FormCard
                title="ביקש לחזור אליו"
                description="השיחה נרשמת, והמעקב נקבע למועד שנבחר."
                action={callBack}
              >
                <input type="hidden" name="lead_id" value={lead.id} />
                <FollowUpFields label="מתי?" />
                <TextAreaField name="note" label="הערה (לא חובה)" rows={2} />
                <SubmitButton label="שמירת השיחה והמעקב" />
              </FormCard>
              <CancelLink href={here} />
            </>
          )}

          {step === 'no-answer' && (
            <>
              <FormCard
                title="לא נענה"
                description="השיחה נרשמת, והמעקב נקבע למועד שנבחר."
                action={noAnswer}
              >
                <input type="hidden" name="lead_id" value={lead.id} />
                <FollowUpFields label="מתי לנסות שוב?" />
                <TextAreaField name="note" label="הערה (לא חובה)" rows={2} />
                <SubmitButton label="שמירת השיחה והמעקב" />
              </FormCard>
              <CancelLink href={here} />
            </>
          )}

          {step === 'next' && (
            <>
              <FormCard
                title="שלב ומעקב"
                description="קידום בצנרת וקביעת המעקב הבא, יחד. שדה שלא שונה נשאר כפי שהוא."
                action={nextStep}
              >
                <input type="hidden" name="lead_id" value={lead.id} />
                <SelectField
                  name="stage"
                  label="שלב"
                  defaultValue=""
                  options={[
                    { value: '', label: `ללא שינוי — ${LEAD_STAGE_LABELS[lead.stage]}` },
                    ...nextStages.map((stage) => ({
                      value: stage,
                      label: LEAD_STAGE_LABELS[stage],
                    })),
                  ]}
                />
                <FollowUpFields label="מעקב" allowKeep />
                <TextAreaField name="note" label="הערה (לא חובה)" rows={2} />
                <SubmitButton label="שמירה" />
              </FormCard>
              {lead.next_follow_up_at !== null && (
                <div className="mt-3">
                  <QuickAction
                    action={completeFollowUp}
                    label="המעקב בוצע"
                    values={{ lead_id: lead.id }}
                  />
                </div>
              )}
              <CancelLink href={here} />
            </>
          )}
        </Section>
      )}

      {((step === null && !deleting) || MORE_STEPS.includes(step ?? '')) && (
        <Section title="עוד פעולות">
          {step === null && !deleting && (
            <NavRows>
              <NavRow
                href={stepHref('next')}
                title="שלב ומעקב"
                explanation="קידום בצנרת, קביעת מעקב או סימון מעקב שבוצע."
              />
              <NavRow
                href={stepHref('assign')}
                title="שיוך אחראי"
                explanation="מי מטפל בליד. אפשר גם להשאיר ללא אחראי."
              />
              <NavRow
                href={stepHref('note')}
                title="הערה מהירה"
                explanation="שתי שורות על מה שנאמר, להיסטוריית הליד."
              />
              {lead.converted_at === null && !closed && (
                <NavRow
                  href={stepHref('quote')}
                  title="פתיחת הצעת מחיר"
                  explanation="נרשמת על הליד; ניתנת לחיוב רק אחרי ההמרה ללקוח."
                />
              )}
              <NavRow
                href={stepHref('edit')}
                title="עריכת פרטי הליד"
                explanation="שם, איש קשר, טלפון, כתובת, אזור, מקור והערות."
              />
              {!closed && (
                <NavRow
                  href={stepHref('lose')}
                  title="סגירה ללא עסקה"
                  explanation="חובה לציין סיבה. הליד יוצא מרשימות העבודה."
                  danger
                />
              )}
            </NavRows>
          )}

          {step === 'assign' && (
            <>
              <FormCard title="שיוך אחראי" action={assign}>
                <input type="hidden" name="lead_id" value={lead.id} />
                <SelectField
                  name="assigned_employee_id"
                  label="אחראי"
                  defaultValue={lead.assigned_employee_id ?? ''}
                  options={[
                    { value: '', label: 'ללא אחראי' },
                    ...employees.map((employee) => ({
                      value: employee.id,
                      label: employee.full_name,
                    })),
                  ]}
                />
                <SubmitButton label="שיוך" />
              </FormCard>
              <CancelLink href={here} />
            </>
          )}

          {step === 'note' && (
            <>
              <FormCard title="הערה מהירה" action={addNote}>
                <input type="hidden" name="lead_id" value={lead.id} />
                <TextAreaField name="body" label="מה נאמר" rows={2} required />
                <SubmitButton label="שמירת הערה" />
              </FormCard>
              <CancelLink href={here} />
            </>
          )}

          {step === 'quote' && lead.converted_at === null && !closed && (
            <>
              <FormCard title="פתיחת הצעת מחיר" action={openQuote}>
                <input type="hidden" name="lead_id" value={lead.id} />
                <TextAreaField name="description" label="תיאור העבודה" rows={2} required />
                <NumberField
                  name="agreed_price"
                  label="הסכום"
                  kind="decimal"
                  hint="מספר עשרוני בשקלים, למשל 1450.00. אפשר להשאיר ריק."
                />
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="is_standard" value="1" defaultChecked />
                  <span>מחיר לפי מחירון</span>
                </label>
                <SubmitButton label="פתיחת הצעה" />
              </FormCard>
              <CancelLink href={here} />
            </>
          )}

          {step === 'edit' && (
            <>
              <FormCard
                title="עריכת פרטי הליד"
                description="הטופס שומר את כל השדות יחד. שדה שנמחק — נמחק."
                action={editDetails}
              >
                <input type="hidden" name="lead_id" value={lead.id} />
                <input type="hidden" name="expected_version" value={String(lead.version)} />
                <TextField
                  name="business_name"
                  label="שם העסק"
                  required
                  defaultValue={lead.business_name}
                />
                <TextField
                  name="contact_name"
                  label="איש קשר"
                  defaultValue={lead.contact_name ?? ''}
                />
                <TextField name="phone" label="טלפון" defaultValue={lead.phone ?? ''} />
                <TextField name="email" label="דוא״ל" defaultValue={lead.email ?? ''} />
                <TextField name="address" label="כתובת" defaultValue={lead.address ?? ''} />
                <ServiceAreaField
                  name="service_area"
                  label="אזור"
                  areas={areas}
                  current={lead.service_area}
                />
                <SelectField
                  name="source"
                  label="מקור"
                  defaultValue={lead.source}
                  options={LEAD_SOURCES.map((value) => ({
                    value,
                    label: LEAD_SOURCE_LABELS[value],
                  }))}
                />
                <TextAreaField
                  name="notes"
                  label="הערות"
                  rows={3}
                  defaultValue={lead.notes ?? ''}
                />
                <SubmitButton label="שמירת הפרטים" />
              </FormCard>
              <CancelLink href={here} />
            </>
          )}

          {step === 'lose' && !closed && (
            <>
              <FormCard
                title="סגירה ללא עסקה"
                description="חובה לציין סיבה. צנרת מלאה בלידים שהתקררו בלי שאיש רשם למה היא הדבר היחיד ש-CRM לא יכול להרשות לעצמו."
                action={moveStage}
              >
                <input type="hidden" name="lead_id" value={lead.id} />
                <input type="hidden" name="stage" value="lost" />
                <TextField name="lost_reason" label="הסיבה" required />
                <SubmitButton label="סגירה ללא עסקה" tone="danger" />
              </FormCard>
              <CancelLink href={here} />
            </>
          )}
        </Section>
      )}

      <Section
        title="הצעות מחיר"
        description="העסקה נסגרת בטלפון או בוואטסאפ ונרשמת במערכת. הצעה לליד תהיה ניתנת לחיוב רק אחרי ההמרה ללקוח."
      >
        <DataTable
          columns={quoteColumns}
          rows={lead.quotes}
          rowKey={(quote) => quote.id}
          empty="לא נפתחו הצעות מחיר לליד הזה."
        />
      </Section>

      {lead.stage === 'won' && lead.converted_at === null && (
        <Section
          title="המרה ללקוח"
          description="זכייה בליד אינה יוצרת לקוח. ההמרה נעשית באשף הקמת הלקוח, שנפתח עם פרטי הליד; בסיום ההקמה נוצר הסניף עם מסלול, והליד מסומן כהומר."
        >
          <Card>
            <RowLink
              href={`/customers/new?${new URLSearchParams(leadWizardParams(lead)).toString()}`}
              label="פתיחת מסך ההמרה"
            />
          </Card>
        </Section>
      )}

      <Section title="היסטוריה">
        <Timeline entries={timelineEntries(lead)} />
      </Section>

      {/*
       * A lead holds no money and no history anyone else relies on, so it is
       * the one record that may be deleted (owner's answer, round 2a,
       * 2026-09-29): "no deletion anywhere" covers employees, customers and
       * branches, which are disabled or archived instead. Since round 2c the
       * deletion sits behind its own confirmation step — never one click.
       */}
      {mayDelete && lead.converted_at === null && (
        <Section title="מחיקה">
          {deleting ? (
            <>
              <FormCard
                title="מחיקת הליד"
                description="מסירה את הליד ואת ההיסטוריה שלו מהמסכים, לצמיתות. ליד שכבר הומר ללקוח אינו ניתן למחיקה."
                action={remove}
              >
                <input type="hidden" name="lead_id" value={lead.id} />
                <SubmitButton label="מחיקת הליד" tone="danger" />
              </FormCard>
              <CancelLink href={here} />
            </>
          ) : step === null ? (
            <NavRows>
              <NavRow
                href={`${here}?delete=1`}
                title="מחיקת הליד"
                explanation="לצמיתות, עם ההיסטוריה. אישור בשלב הבא."
                danger
              />
            </NavRows>
          ) : null}
        </Section>
      )}
    </>
  );
}
