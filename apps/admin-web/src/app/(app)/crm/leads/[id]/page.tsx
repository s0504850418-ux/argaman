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
import { nextStagesFrom } from '@argaman/business-rules';
import { leadWizardParams } from '@argaman/client-core';
import {
  LEAD_ACTIVITY_LABELS,
  LEAD_CALL_OUTCOMES,
  LEAD_CALL_OUTCOME_LABELS,
  LEAD_SOURCES,
  LEAD_SOURCE_LABELS,
  LEAD_STAGE_LABELS,
} from '@argaman/shared-types';
import type { LeadCallOutcome, LeadSource, LeadStage } from '@argaman/shared-types';

import {
  ActionRow,
  Badge,
  Card,
  ContactAction,
  DataTable,
  DateTimeField,
  ErrorPanel,
  Field,
  FieldGrid,
  FormCard,
  FormError,
  FormSuccess,
  InlineForm,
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
import type { Column, TimelineEntry } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { QUOTE_OUTCOME_LABELS } from '@/lib/labels';
import {
  FOLLOW_UP_BUCKET_LABELS,
  emailHref,
  followUpPresets,
  followUpTone,
  followUpInstantFrom,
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
 * One lead, and everything anybody does to it.
 *
 * Built around a single measurement: how many interactions the common acts
 * cost. Moving a stage is one — a row of buttons, one per stage the lead may
 * move to, so nothing is selected and then confirmed. Setting a follow-up is
 * one for the three dates it usually is, and a field for the times it is not.
 * Telephoning and messaging are one, and they are plain links, because the
 * operating system already knows how to open them.
 *
 * The order down the page is the order of the work: who they are and how to
 * reach them, what to do next, what was said, what was quoted, what happened.
 * A lead that has been won ends with the one act that is not reversible, kept
 * off this page so nobody performs it by reflex: since round 2b (DECISIONS.md
 * §5 amended) conversion is the customer set-up wizard, opened prefilled from
 * the lead, and the site is created with its plan at the wizard's finish.
 */

function leadHref(id: string): string {
  return `/crm/leads/${id}`;
}

function isSource(value: string): value is LeadSource {
  return (LEAD_SOURCES as readonly string[]).includes(value);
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

  if (failure !== null) redirect(withError(leadHref(id), failure));
  redirect(withDone(leadHref(id)));
}

async function setFollowUp(formData: FormData) {
  'use server';

  const id = textField(formData, 'lead_id');
  // A preset arrives as a ready instant; a typed date arrives as a local
  // wall-clock value with no zone and is converted in the business timezone.
  const at = followUpInstantFrom(
    optionalTextField(formData, 'at'),
    optionalTextField(formData, 'at_local'),
  );

  if (at === null) {
    /*
     * An empty date box is somebody changing their mind, not a completed
     * follow-up.
     *
     * `at: null` is how the API is told a follow-up was done, and this form is
     * the only place the two could be confused — clearing has its own button
     * beside it. Without this the browser would happily submit an empty
     * `datetime-local`, the follow-up would be silently destroyed, and the
     * timeline would say it had been carried out.
     */
    redirect(withError(leadHref(id), 'VALIDATION_FAILED'));
  }

  const failure = await runAction(async () => {
    await scheduleLeadFollowUp(serverApiClient(), id, {
      at,
      note: optionalTextField(formData, 'note'),
    });
  });

  revalidatePath(leadHref(id));

  if (failure !== null) redirect(withError(leadHref(id), failure));
  redirect(withDone(leadHref(id)));
}

async function completeFollowUp(formData: FormData) {
  'use server';

  const id = textField(formData, 'lead_id');

  const failure = await runAction(async () => {
    await scheduleLeadFollowUp(serverApiClient(), id, { at: null });
  });

  revalidatePath(leadHref(id));

  if (failure !== null) redirect(withError(leadHref(id), failure));
  redirect(withDone(leadHref(id)));
}

async function addNote(formData: FormData) {
  'use server';

  const id = textField(formData, 'lead_id');

  const failure = await runAction(async () => {
    await addLeadNote(serverApiClient(), id, { body: textField(formData, 'body') });
  });

  revalidatePath(leadHref(id));

  if (failure !== null) redirect(withError(leadHref(id), failure));
  redirect(withDone(leadHref(id)));
}

/**
 * "תיעוד שיחה" (owner instruction 8, 2026-09-24): how the call went, and a
 * line of note. The button pressed is the outcome; the time is the server's.
 */
async function logCall(formData: FormData) {
  'use server';

  const id = textField(formData, 'lead_id');
  const outcome = textField(formData, 'outcome');

  const failure = await runAction(async () => {
    await logLeadCall(serverApiClient(), id, {
      outcome: (LEAD_CALL_OUTCOMES as readonly string[]).includes(outcome)
        ? (outcome as LeadCallOutcome)
        : 'answered',
      note: optionalTextField(formData, 'note'),
    });
  });

  revalidatePath(leadHref(id));

  if (failure !== null) redirect(withError(leadHref(id), failure));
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

  if (failure !== null) redirect(withError(leadHref(id), failure));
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

  if (failure !== null) redirect(withError(leadHref(id), failure));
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

  if (failure !== null) redirect(withError(leadHref(id), failure));
  redirect(withDone(leadHref(id)));
}

async function remove(formData: FormData) {
  'use server';

  const id = textField(formData, 'lead_id');

  const failure = await runAction(async () => {
    await deleteLead(serverApiClient(), id);
  });

  revalidatePath('/crm/leads');

  if (failure !== null) redirect(withError(leadHref(id), failure));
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

export default async function LeadPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; done?: string }>;
}) {
  const { id } = await params;
  const { error, done } = await searchParams;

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

  const presets = followUpPresets(new Date());
  const nextStages = nextStagesFrom(lead.stage).filter((stage) => stage !== 'lost');
  const closed = lead.stage === 'won' || lead.stage === 'lost';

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

      <Section
        title="תיעוד שיחה"
        description="אחרי שיחה מהנייד: לוחצים על מה שקרה. התאריך והשעה נרשמים לבד, וההערה לא חובה."
      >
        <form action={logCall} className="space-y-2 rounded-lg border border-line bg-white p-4">
          <input type="hidden" name="lead_id" value={lead.id} />
          <TextAreaField name="note" label="הערה (לא חובה)" rows={2} />
          <ActionRow>
            {LEAD_CALL_OUTCOMES.map((outcome) => (
              <button
                key={outcome}
                type="submit"
                name="outcome"
                value={outcome}
                className="rounded-md border border-sand px-3 py-1.5 text-sm hover:bg-base"
              >
                {LEAD_CALL_OUTCOME_LABELS[outcome]}
              </button>
            ))}
          </ActionRow>
        </form>
      </Section>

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

      {!closed && (
        <Section
          title="הצעד הבא"
          description="כל פעולה כאן היא לחיצה אחת. מה שדורש הקלדה — הערה, סיבת סגירה, מועד לא שגרתי — יש לו שדה משלו."
        >
          <Card>
            <div className="text-xs text-muted">קידום בצנרת</div>
            <div className="mt-2">
              <ActionRow>
                {nextStages.map((stage) => (
                  <QuickAction
                    key={stage}
                    action={moveStage}
                    label={LEAD_STAGE_LABELS[stage]}
                    values={{ lead_id: lead.id, stage }}
                    tone={stage === 'won' ? 'primary' : 'secondary'}
                  />
                ))}
              </ActionRow>
            </div>

            <div className="mt-4 text-xs text-muted">מעקב</div>
            <div className="mt-2">
              <ActionRow>
                {presets.map((preset) => (
                  <QuickAction
                    key={preset.key}
                    action={setFollowUp}
                    label={preset.label}
                    values={{ lead_id: lead.id, at: preset.at }}
                  />
                ))}
                {lead.next_follow_up_at === null ? null : (
                  <QuickAction
                    action={completeFollowUp}
                    label="המעקב בוצע"
                    values={{ lead_id: lead.id }}
                  />
                )}
              </ActionRow>
            </div>

            <div className="mt-3">
              <InlineForm action={setFollowUp}>
                <input type="hidden" name="lead_id" value={lead.id} />
                <DateTimeField name="at_local" label="מועד אחר" hint="שעון ישראל" />
                <SubmitButton label="קביעת מעקב" />
              </InlineForm>
            </div>

            <div className="mt-4 text-xs text-muted">שיוך אחראי</div>
            <div className="mt-2">
              <InlineForm action={assign}>
                <input type="hidden" name="lead_id" value={lead.id} />
                <SelectField
                  name="assigned_employee_id"
                  label="אחראי"
                  options={[
                    { value: '', label: 'ללא אחראי' },
                    ...employees.map((employee) => ({
                      value: employee.id,
                      label: employee.full_name,
                    })),
                  ]}
                />
                <SubmitButton label="שיוך" />
              </InlineForm>
            </div>
          </Card>
        </Section>
      )}

      {!closed && (
        <Section title="סגירה ללא עסקה">
          <FormCard
            title="הליד לא נסגר"
            description="חובה לציין סיבה. צנרת מלאה בלידים שהתקררו בלי שאיש רשם למה היא הדבר היחיד ש-CRM לא יכול להרשות לעצמו."
            action={moveStage}
          >
            <input type="hidden" name="lead_id" value={lead.id} />
            <input type="hidden" name="stage" value="lost" />
            <TextField name="lost_reason" label="הסיבה" required />
            <SubmitButton label="סגירה ללא עסקה" tone="danger" />
          </FormCard>
        </Section>
      )}

      <Section title="הערה מהירה">
        <InlineForm action={addNote}>
          <input type="hidden" name="lead_id" value={lead.id} />
          <div className="w-full sm:w-2/3">
            <TextAreaField name="body" label="מה נאמר" rows={2} required />
          </div>
          <SubmitButton label="שמירת הערה" />
        </InlineForm>
      </Section>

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

        {lead.converted_at === null && !closed && (
          <div className="mt-3">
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
          </div>
        )}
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

      <Section title="פרטי הליד">
        <FormCard
          title="עריכה"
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
          <TextField name="contact_name" label="איש קשר" defaultValue={lead.contact_name ?? ''} />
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
            options={LEAD_SOURCES.map((value) => ({ value, label: LEAD_SOURCE_LABELS[value] }))}
          />
          <TextAreaField name="notes" label="הערות" rows={3} defaultValue={lead.notes ?? ''} />
          <SubmitButton label="שמירת הפרטים" />
        </FormCard>
      </Section>

      <Section title="היסטוריה">
        <Timeline entries={timelineEntries(lead)} />
      </Section>

      {/*
       * A lead holds no money and no history anyone else relies on, so it is the one record that may be deleted (owner's answer, round 2a, 2026-09-29): "no deletion anywhere" covers employees, customers and branches, which are disabled or archived instead.
       */}
      {mayDelete && lead.converted_at === null && (
        <Section
          title="מחיקה"
          description="מסירה את הליד ואת ההיסטוריה שלו מהמסכים. ליד שכבר הומר ללקוח אינו ניתן למחיקה — מחיקתו הייתה משאירה סניף שאיש אינו יודע מאיפה הגיע."
        >
          <QuickAction
            action={remove}
            label="מחיקת הליד"
            values={{ lead_id: lead.id }}
            tone="danger"
          />
        </Section>
      )}
    </>
  );
}
