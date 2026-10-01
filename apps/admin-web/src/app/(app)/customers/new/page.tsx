import type { ReactNode } from 'react';

import { revalidatePath } from 'next/cache';
import Link from 'next/link';
import { redirect } from 'next/navigation';

import {
  convertLead,
  createSite,
  createSiteContractTerms,
  getLead,
  listChecklistTemplates,
  listCustomers,
  listEmployees,
  listMaintenanceLabels,
  listPlanTemplates,
  listServiceAreas,
} from '@argaman/api-client';
import type {
  ChecklistTemplate,
  CustomerSummary,
  EmployeeSummary,
  LeadDetail,
  MaintenanceRowBody,
  PlanTemplate,
} from '@argaman/api-client';
import {
  DEFAULT_VISIT_START,
  SETUP_STEPS,
  VISIT_DAYS,
  initialPlanFromTemplate,
  resolveServiceAreaChoice,
  techniciansForArea,
} from '@argaman/client-core';
import type { SetupStep } from '@argaman/client-core';
import { businessDate } from '@argaman/business-rules';
import { MAINTENANCE_FREQUENCY_LABELS, hebrewCount } from '@argaman/shared-types';

import { ContractTermsFields } from '@/components/contract-terms-section';
import {
  BlockedNotice,
  CancelLink,
  Card,
  CheckboxField,
  DateField,
  ErrorPanel,
  FieldGrid,
  Field,
  FormError,
  HiddenField,
  Note,
  NumberField,
  PageHeader,
  RadioGroupField,
  RowLink,
  Section,
  SelectField,
  ServiceAreaField,
  SubmitButton,
  TextField,
  TimeField,
  buttonClass,
} from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { contractTermsFromForm } from '@/lib/contract-terms-form';
import { formatInstant, formatMoney } from '@/lib/format';
import { optionalTextField, runAction, textField, withError } from '@/lib/forms';
import { newChangeId } from '@/lib/portal';

export const dynamic = 'force-dynamic';

/**
 * Setting a customer up — the only way a new customer or branch is added
 * (owner instruction, round 2a item 9; the maintenance step added in round
 * 2d part 2, decision 4).
 *
 * Four steps on one screen, with the progress on top: (1) the customer and
 * the branch; (2) the plan, required — a package, the date it starts, the
 * weekday and hour of its visits; (3) the preventive-maintenance plan —
 * optional, starting empty, rows of "equipment · quantity · every N months";
 * (4) the regular technician, and for management the contract terms. "סיום"
 * sends it all as one request — `POST /sites`, or `POST /leads/:id/convert`
 * when a lead is being converted — which makes the customer, the site, the
 * plan with its visits, the maintenance rows and the regular technician in
 * one transaction.
 *
 * Nothing on this interface runs in the browser, so every step before the
 * last is a GET form that carries the typed values forward in the address;
 * the maintenance rows ride one `mrows` parameter as JSON, and "הוספת שורה"
 * and "הסרה" are plain submits of the same form. The last step is the one
 * POST.
 */

interface StepOne {
  existing: boolean;
  customerId: string | null;
  customerName: string | null;
  legalName: string | null;
  name: string;
  address: string;
  serviceArea: string | null;
  /**
   * The business owner (fix run 2026-10-01, finding 1) - the carried
   * contact_name/contact_phone params, kept under their old names so a lead
   * card's prefill link keeps working. The branch's own contact person is
   * typed later on the site card, optionally.
   */
  contactName: string | null;
  contactPhone: string | null;
}

type Params = Record<string, string | string[] | undefined>;

/** The single value of a parameter Next may hand over as repeated. */
function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function stepOneFrom(params: Params): StepOne {
  const tidy = (value: string | string[] | undefined) => {
    const trimmed = (one(value) ?? '').trim();
    return trimmed === '' ? null : trimmed;
  };
  return {
    existing: one(params['existing']) === '1' || tidy(params['customer_id']) !== null,
    customerId: tidy(params['customer_id']),
    customerName: tidy(params['customer_name']),
    legalName: tidy(params['legal_name']),
    name: (one(params['name']) ?? '').trim(),
    address: (one(params['address']) ?? '').trim(),
    serviceArea: resolveServiceAreaChoice(
      one(params['service_area']) ?? '',
      one(params['service_area_new']) ?? '',
    ),
    contactName: tidy(params['contact_name']),
    contactPhone: tidy(params['contact_phone']),
  };
}

/** What step 1 still lacks, in words; empty when it may go on. */
function stepOneProblems(step: StepOne): string[] {
  const problems: string[] = [];
  if (step.existing ? step.customerId === null : step.customerName === null) {
    problems.push(step.existing ? 'יש לבחור לקוח.' : 'שם הלקוח הוא שדה חובה.');
  }
  // A first branch takes the business's name (finding 1): only a branch
  // added beside an existing customer needs a name of its own.
  if (step.existing && step.name === '') problems.push('שם הסניף הוא שדה חובה.');
  if (step.address === '') problems.push('כתובת היא שדה חובה.');
  if (step.serviceArea === null) problems.push('אזור שירות הוא שדה חובה.');
  return problems;
}

/** The plan step's values, carried forward from step 2 on. */
interface StepPlan {
  templateId: string | null;
  validFrom: string;
  visitDay: string;
  visitTime: string;
}

function stepPlanFrom(params: Params, today: string): StepPlan {
  const templateId = (one(params['template_id']) ?? '').trim();
  return {
    templateId: templateId === '' ? null : templateId,
    validFrom: (one(params['valid_from']) ?? '').trim() || today,
    visitDay: (one(params['visit_day']) ?? '0').trim(),
    visitTime: (one(params['visit_time']) ?? '').trim() || DEFAULT_VISIT_START,
  };
}

/** One maintenance row as `mrows` holds it (round 2d part 2). */
interface RowDraft {
  /** A checklist template's id, or null for a free "other" row. */
  t: string | null;
  /** The shown label: the template's name, or the free text. */
  l: string;
  q: number;
  f: number;
  /** Empty means "the plan's start" — the server anchors it. */
  a: string | null;
}

const FREQUENCIES = [1, 2, 3, 6, 12] as const;

function rowsFrom(raw: string | string[] | undefined): RowDraft[] {
  try {
    const parsed: unknown = JSON.parse(one(raw) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (row): row is RowDraft =>
        typeof row === 'object' &&
        row !== null &&
        typeof (row as { l?: unknown }).l === 'string' &&
        typeof (row as { q?: unknown }).q === 'number' &&
        typeof (row as { f?: unknown }).f === 'number',
    );
  } catch {
    return [];
  }
}

/**
 * The maintenance stage's rows after this render's own act: a removal by
 * index, or an addition from the stage's new-row fields.
 */
function maintenanceRowsFrom(
  params: Params,
  templates: readonly ChecklistTemplate[],
): { rows: RowDraft[]; problem: string | null } {
  let rows = rowsFrom(params['mrows']);

  const remove = one(params['remove']);
  if (remove !== undefined && remove !== '') {
    const at = Number(remove);
    rows = rows.filter((_, index) => index !== at);
  }

  let problem: string | null = null;
  if (one(params['add']) === '1') {
    const choice = (one(params['type_choice']) ?? '').trim();
    const freeLabel = (one(params['new_label']) ?? '').trim();
    const quantity = Number(one(params['new_quantity']) ?? '');
    const frequency = Number(one(params['new_frequency']) ?? '');
    const anchor = (one(params['new_anchor']) ?? '').trim();

    const template = choice.startsWith('t:')
      ? templates.find((item) => item.id === choice.slice(2))
      : undefined;
    const label = template?.name ?? (choice === 'other' ? freeLabel : choice.slice(2));

    if (choice === '') problem = 'יש לבחור סוג ציוד או ביקורת.';
    else if (choice === 'other' && freeLabel === '') problem = 'שורת "אחר" חייבת סוג ציוד.';
    else if (!Number.isInteger(quantity) || quantity < 1) {
      problem = 'הכמות חייבת להיות מספר שלם של 1 לפחות.';
    } else if (!(FREQUENCIES as readonly number[]).includes(frequency)) {
      problem = 'יש לבחור תדירות מהרשימה.';
    } else {
      rows = [
        ...rows,
        {
          t: template?.id ?? null,
          l: label,
          q: quantity,
          f: frequency,
          a: anchor === '' ? null : anchor,
        },
      ];
    }
  }

  return { rows, problem };
}

function rowLine(row: RowDraft): string {
  return `${row.l} · ${hebrewCount(row.q, 'פריט אחד', 'פריטים')} · ${MAINTENANCE_FREQUENCY_LABELS[row.f] ?? ''}${row.a === null ? '' : ` · מ-${row.a}`}`;
}

/** Step 1 + 2 values (and the lead) as hidden fields / a query, carried forward. */
const CARRIED_KEYS = [
  'existing',
  'customer_id',
  'customer_name',
  'legal_name',
  'name',
  'address',
  'service_area',
  'service_area_new',
  'contact_name',
  'contact_phone',
  'lead_id',
  'template_id',
  'valid_from',
  'visit_day',
  'visit_time',
  'mrows',
] as const;

function carriedQuery(params: Params, upTo: 'site' | 'plan' | 'maintenance'): string {
  const until =
    upTo === 'site'
      ? CARRIED_KEYS.indexOf('lead_id') + 1
      : upTo === 'plan'
        ? CARRIED_KEYS.indexOf('visit_time') + 1
        : CARRIED_KEYS.length;
  const query = new URLSearchParams();
  for (const key of CARRIED_KEYS.slice(0, until)) {
    const value = one(params[key]);
    if (value !== undefined && value !== '') query.set(key, value);
  }
  return query.toString();
}

function CarriedFields({
  params,
  upTo,
}: {
  params: Params;
  upTo: 'site' | 'plan' | 'maintenance';
}) {
  const query = new URLSearchParams(carriedQuery(params, upTo));
  return (
    <>
      {[...query.entries()].map(([key, value]) => (
        <HiddenField key={key} name={key} value={value} />
      ))}
    </>
  );
}

function templateDescription(template: PlanTemplate): string {
  const parts = [
    `${String(template.visits_per_month)} ביקורים בחודש`,
    `${template.hours_per_visit.replace(/\.00$/, '')} שעות לביקור`,
    `${formatMoney(template.monthly_price)} לחודש לפני מע״מ`,
  ];
  if (template.sos_hourly_rate !== null) {
    parts.push(`קריאת חירום ${formatMoney(template.sos_hourly_rate)}`);
  }
  return parts.join(' · ');
}

function technicianLabel(employee: EmployeeSummary): string {
  const role = employee.role === 'senior_technician' ? 'טכנאי בכיר' : 'טכנאי';
  return employee.territory === null
    ? `${employee.full_name} — ${role}, ללא אזור`
    : `${employee.full_name} — ${role}, ${employee.territory}`;
}

/**
 * "סיום": the customer, the site, the first plan with its visits, the
 * maintenance rows and the regular technician, in one request; then, for
 * management, the contract terms, which are a separate version under their
 * own permission.
 *
 * With a `lead_id`, the one request is `POST /leads/:id/convert` — the same
 * set-up through the same function, which also marks the lead converted with
 * a link to the site, exactly once (DECISIONS.md §5 amended).
 */
async function finish(formData: FormData) {
  'use server';

  const client = serverApiClient();
  const templateId = textField(formData, 'template_id');
  const validFrom = textField(formData, 'valid_from');
  const technician = textField(formData, 'default_technician_id');
  const leadId = textField(formData, 'lead_id');
  const back = `/customers/new?${textField(formData, 'carried')}&go=tech`;
  let siteId = '';

  const maintenanceRows: MaintenanceRowBody[] = rowsFrom(textField(formData, 'mrows') || '[]').map(
    (row) => ({
      template_id: row.t,
      equipment_label: row.t === null ? row.l : null,
      quantity: row.q,
      frequency_months: row.f,
      anchor_date: row.a,
    }),
  );

  const failure = await runAction(async () => {
    const template = (await listPlanTemplates(client)).find(
      (candidate) => candidate.id === templateId && candidate.is_active,
    );
    if (template === undefined) throw new Error('template');
    const plan = initialPlanFromTemplate(template, {
      validFrom,
      dayOfWeek: Number(textField(formData, 'visit_day')),
      startTime: textField(formData, 'visit_time') || DEFAULT_VISIT_START,
    });
    const idempotencyKey = textField(formData, 'client_change_id');
    const shared = {
      customer_id: optionalTextField(formData, 'customer_id'),
      customer_name: optionalTextField(formData, 'customer_name'),
      legal_name: optionalTextField(formData, 'legal_name'),
      // The business owner (finding 1); the branch contact left set-up.
      owner_contact_name: optionalTextField(formData, 'contact_name'),
      owner_contact_phone: optionalTextField(formData, 'contact_phone'),
      service_area: optionalTextField(formData, 'service_area'),
      default_technician_id: technician === '' || technician === 'none' ? null : technician,
      plan,
      maintenance_rows: maintenanceRows.length > 0 ? maintenanceRows : null,
    };

    if (leadId === '') {
      const created = await createSite(
        client,
        {
          ...shared,
          // Empty: the first branch takes the business's name (finding 1).
          name: optionalTextField(formData, 'name'),
          address: textField(formData, 'address'),
        },
        { idempotencyKey },
      );
      siteId = created.id;
    } else {
      const converted = await convertLead(
        client,
        leadId,
        {
          ...shared,
          site_name: optionalTextField(formData, 'name'),
          site_address: textField(formData, 'address'),
        },
        { idempotencyKey },
      );
      siteId = converted.site_id ?? '';
    }
  });

  revalidatePath('/customers');
  if (leadId !== '') revalidatePath(`/crm/leads/${leadId}`);
  if (failure !== null) redirect(withError(back, failure));

  // The contract terms, when management asked for them: a version of their
  // own, from the plan's first day. The site already stands; a refusal here
  // lands on its card, where the terms form is.
  if (formData.get('has_contract_terms') === '1') {
    const termsFailure = await runAction(async () => {
      await createSiteContractTerms(client, siteId, {
        ...contractTermsFromForm(formData),
        valid_from: validFrom,
        change_reason: 'הקמת לקוח',
        notes: null,
      });
    });
    if (termsFailure !== null) {
      redirect(withError(`/customers/${siteId}?created=1`, termsFailure));
    }
  }

  redirect(`/customers/${siteId}?created=1`);
}

function Progress({ current }: { current: SetupStep }) {
  const reached = SETUP_STEPS.findIndex((step) => step.key === current);
  return (
    <ol className="mb-4 flex flex-wrap gap-2" aria-label="שלבי ההקמה">
      {SETUP_STEPS.map((step, index) => {
        const isDone = index < reached;
        const isCurrent = step.key === current;
        const look = isDone
          ? 'bg-mint text-success-text'
          : isCurrent
            ? 'bg-sky text-blue-deep'
            : 'border-[1.5px] border-sand bg-white text-muted';
        return (
          <li
            key={step.key}
            aria-current={isCurrent ? 'step' : undefined}
            className={`rounded-pill px-3 py-1 font-heading text-xs font-bold ${look}`}
          >
            {`${String(index + 1)}. ${step.label}${isDone ? ' ✓' : ''}`}
          </li>
        );
      })}
    </ol>
  );
}

/** The summary of what was already chosen, with a link back to edit it. */
function StepSummary({
  title,
  editHref,
  children,
}: {
  title: string;
  editHref: string;
  children: ReactNode;
}) {
  return (
    <section className="mb-4 rounded-lg border border-line bg-white p-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="font-heading text-sm font-bold text-ink">{title}</h2>
        <Link
          href={editHref}
          className="font-heading text-sm font-bold text-blue-deep hover:text-blue"
        >
          עריכה
        </Link>
      </div>
      {children}
    </section>
  );
}

export default async function NewCustomerPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const actor = await currentActor();
  if (!hasRole(actor, ['owner_admin', 'office_staff'])) {
    return <BlockedNotice title="הקמת לקוח" detail="הקמת לקוח וסניף היא להנהלה ולמשרד בלבד." />;
  }
  const isOwner = hasRole(actor, ['owner_admin']);
  const leadId = (one(params['lead_id']) ?? '').trim();
  const today = businessDate(new Date());
  const stepOne = stepOneFrom(params);
  const stepPlan = stepPlanFrom(params, today);

  const wantsPlanStage = one(params['step']) === '2';
  const problems = wantsPlanStage ? stepOneProblems(stepOne) : [];
  const stage: 'site' | 'plan' | 'maintenance' | 'technician' =
    one(params['go']) === 'tech'
      ? 'technician'
      : one(params['step']) === '3'
        ? 'maintenance'
        : wantsPlanStage && problems.length === 0
          ? 'plan'
          : 'site';

  let customers: CustomerSummary[] = [];
  let areas: string[] = [];
  let templates: PlanTemplate[] = [];
  let employees: EmployeeSummary[] = [];
  let checklistTemplates: ChecklistTemplate[] = [];
  let usedLabels: string[] = [];
  let lead: LeadDetail | null = null;
  try {
    const client = serverApiClient();
    [customers, areas, templates, employees, checklistTemplates, usedLabels, lead] =
      await Promise.all([
        stepOne.existing
          ? listCustomers(client, { status: 'active', limit: 200 }).then((page) => page.items)
          : Promise.resolve([]),
        listServiceAreas(client).catch(() => []),
        stage === 'plan' || stage === 'technician'
          ? listPlanTemplates(client)
          : Promise.resolve([]),
        stage === 'technician' ? listEmployees(client) : Promise.resolve([]),
        stage === 'maintenance' || stage === 'technician'
          ? listChecklistTemplates(client).catch(() => [])
          : Promise.resolve([]),
        stage === 'maintenance'
          ? listMaintenanceLabels(client).catch(() => [])
          : Promise.resolve([]),
        leadId === '' ? Promise.resolve(null) : getLead(client, leadId),
      ]);
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const title = stepOne.existing ? 'הוספת סניף' : 'לקוח חדש';
  const chosenCustomer = customers.find((customer) => customer.id === stepOne.customerId) ?? null;

  // The wizard entry's guards (round 2b): the lead card offers conversion
  // only while it is won and unconverted, and this is where an old link or a
  // second tab lands instead of a second conversion.
  if (lead !== null && lead.converted_at !== null) {
    return (
      <>
        <PageHeader
          title={`המרה של הליד ${lead.business_name}`}
          backHref={`/crm/leads/${lead.id}`}
          backLabel="חזרה לליד"
        />
        <BlockedNotice
          title="הליד הזה כבר הומר ללקוח"
          detail={`ההמרה בוצעה ב־${formatInstant(lead.converted_at)}. לחיצה חוזרת לא תיצור לקוח או סניף נוספים.`}
        />
        <Section title="הרשומות שנוצרו">
          <Card>
            <RowLink href={`/customers/${lead.converted_site_id ?? ''}`} label="כרטיס הסניף" />
          </Card>
        </Section>
      </>
    );
  }
  if (lead !== null && lead.stage !== 'won') {
    return (
      <>
        <PageHeader
          title={`המרה של הליד ${lead.business_name}`}
          backHref={`/crm/leads/${lead.id}`}
          backLabel="חזרה לליד"
        />
        <BlockedNotice
          title="הליד עדיין לא נסגר בהצלחה"
          detail="המרה ללקוח אפשרית רק אחרי שהליד סומן כנסגר בהצלחה. סימון הזכייה עצמו אינו יוצר דבר — הוא רק רושם שהעסקה סוכמה."
        />
      </>
    );
  }

  const convertingLine =
    lead === null ? null : (
      <p className="mb-4 font-heading text-sm font-bold text-blue-deep">
        המרה של הליד {lead.business_name} — הסניף ייווצר עם מסלול, והליד יסומן כהומר.
      </p>
    );

  const description = 'ארבעה שלבים: לקוח וסניף, מסלול, תחזוקה מונעת (רשות), טכנאי קבוע.';

  // A lead usually becomes a new customer, but the old conversion form also
  // opened a branch under an existing one; this keeps that door.
  const toggleExistingHref = (() => {
    const query = new URLSearchParams();
    for (const [key, raw] of Object.entries(params)) {
      const value = one(raw);
      if (value !== undefined && value !== '' && key !== 'step' && key !== 'error') {
        query.set(key, value);
      }
    }
    if (stepOne.existing) {
      query.delete('existing');
      query.delete('customer_id');
    } else {
      query.set('existing', '1');
    }
    return `/customers/new?${query.toString()}`;
  })();

  if (stage === 'site') {
    return (
      <>
        <PageHeader title={title} backHref="/customers" description={description} />
        {convertingLine}
        <Progress current="site" />
        <FormError code={one(params['error'])} />
        {problems.length > 0 && <ErrorBox lines={problems} />}
        <form
          method="get"
          action="/customers/new"
          className="space-y-3 rounded-lg border border-line bg-white p-4"
        >
          <h2 className="font-heading text-sm font-bold text-ink">1. לקוח וסניף</h2>
          <HiddenField name="step" value="2" />
          {leadId !== '' && <HiddenField name="lead_id" value={leadId} />}
          {stepOne.existing ? (
            <>
              <HiddenField name="existing" value="1" />
              <SelectField
                name="customer_id"
                label="לקוח"
                required
                defaultValue={stepOne.customerId ?? ''}
                options={[
                  { value: '', label: 'בחרו לקוח' },
                  ...customers.map((customer) => ({ value: customer.id, label: customer.name })),
                ]}
              />
            </>
          ) : (
            <>
              <TextField
                name="customer_name"
                label="שם הלקוח"
                required
                defaultValue={stepOne.customerName ?? ''}
              />
              <TextField
                name="legal_name"
                label="שם משפטי (לא חובה)"
                hint="זה השם שיופיע על החשבונית."
                defaultValue={stepOne.legalName ?? ''}
              />
              <TextField
                name="contact_name"
                label="בעל העסק — שם"
                defaultValue={stepOne.contactName ?? ''}
              />
              <TextField
                name="contact_phone"
                label="טלפון בעל העסק"
                hint="האיש שאיתו סוגרים עניינים. איש קשר בסניף מוזן בכרטיס הסניף, לא חובה."
                defaultValue={stepOne.contactPhone ?? ''}
              />
            </>
          )}
          {stepOne.existing ? (
            <TextField name="name" label="שם הסניף" required defaultValue={stepOne.name} />
          ) : (
            <p className="text-sm text-muted">הסניף הראשון נקרא על שם הלקוח.</p>
          )}
          <TextField name="address" label="כתובת" required defaultValue={stepOne.address} />
          <ServiceAreaField
            name="service_area"
            label="אזור שירות (חובה)"
            areas={areas}
            current={stepOne.serviceArea}
            required
          />
          {leadId !== '' && (
            <Link
              href={toggleExistingHref}
              className="block font-heading text-sm font-bold text-blue-deep hover:text-blue"
            >
              {stepOne.existing ? 'במקום זה: יצירת לקוח חדש מהליד' : 'סניף נוסף אצל לקוח קיים?'}
            </Link>
          )}
          <button type="submit" className={buttonClass('primary', 'md')}>
            המשך — מסלול
          </button>
        </form>
        <CancelLink href="/customers" />
      </>
    );
  }

  const siteQuery = carriedQuery(params, 'site');
  const stepOneSummary = (
    <StepSummary title="1. לקוח וסניף" editHref={`/customers/new?${siteQuery}`}>
      <FieldGrid>
        <Field
          label="לקוח"
          value={
            stepOne.existing ? (chosenCustomer?.name ?? 'לקוח קיים') : (stepOne.customerName ?? '')
          }
        />
        <Field
          label="סניף"
          value={
            stepOne.name || (stepOne.existing ? '' : (stepOne.customerName ?? '')) || 'על שם הלקוח'
          }
        />
        <Field label="כתובת" value={stepOne.address} />
        <Field label="אזור שירות" value={stepOne.serviceArea ?? ''} />
        <Field
          label="בעל העסק"
          value={
            [stepOne.contactName, stepOne.contactPhone]
              .filter((part) => part !== null)
              .join(' · ') || '—'
          }
        />
      </FieldGrid>
    </StepSummary>
  );

  if (stage === 'plan') {
    const active = templates.filter((template) => template.is_active);
    return (
      <>
        <PageHeader title={title} backHref="/customers" description={description} />
        {convertingLine}
        <Progress current="plan" />
        <FormError code={one(params['error'])} />
        {stepOneSummary}

        <form
          method="get"
          action="/customers/new"
          className="space-y-3 rounded-lg border border-line bg-white p-4"
        >
          <h2 className="font-heading text-sm font-bold text-ink">2. מסלול (חובה)</h2>
          <CarriedFields params={params} upTo="site" />
          <HiddenField name="step" value="3" />
          {active.length === 0 ? (
            <Note>אין מסלולים פעילים במחירון. יש להוסיף מסלול במסך המחירון לפני הקמת לקוח.</Note>
          ) : (
            <RadioGroupField
              name="template_id"
              legend="מסלול מהמחירון"
              defaultValue={stepPlan.templateId ?? ''}
              options={active.map((template) => ({
                value: template.id,
                label: template.name,
                description: templateDescription(template),
              }))}
              hint="כל תנאי המסלול נלקחים מהמחירון. שינוי מאוחר יותר — במסך המסלול של הסניף."
            />
          )}
          <DateField
            name="valid_from"
            label="בתוקף מתאריך"
            required
            defaultValue={stepPlan.validFrom}
            min={today}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <SelectField
              name="visit_day"
              label="יום הביקור הקבוע"
              required
              defaultValue={stepPlan.visitDay}
              options={VISIT_DAYS.map((day) => ({ value: String(day.value), label: day.label }))}
            />
            <TimeField
              name="visit_time"
              label="שעת הביקור"
              required
              defaultValue={stepPlan.visitTime}
            />
          </div>
          <Note>
            הביקורים המתגלגלים של הסניף נקבעים מהמסלול: מספר הביקורים בחודש לפי המסלול, ביום ובשעה
            שנבחרו.
          </Note>
          <button type="submit" className={buttonClass('primary', 'md')}>
            המשך — תחזוקה מונעת
          </button>
        </form>
        <CancelLink href="/customers" />
      </>
    );
  }

  const planTemplate = templates.find((template) => template.id === stepPlan.templateId) ?? null;
  const planQuery = carriedQuery(params, 'plan');
  const stepPlanSummary = (
    <StepSummary title="2. מסלול" editHref={`/customers/new?${planQuery}&step=2`}>
      <FieldGrid>
        <Field label="מסלול" value={planTemplate?.name ?? stepPlan.templateId ?? '—'} />
        <Field label="בתוקף מתאריך" value={stepPlan.validFrom} />
        <Field
          label="יום ושעה"
          value={`${VISIT_DAYS.find((day) => String(day.value) === stepPlan.visitDay)?.label ?? ''} · ${stepPlan.visitTime}`}
        />
      </FieldGrid>
    </StepSummary>
  );

  if (stage === 'maintenance') {
    const { rows, problem } = maintenanceRowsFrom(params, checklistTemplates);
    const mrows = JSON.stringify(rows);
    const activeChecklists = checklistTemplates.filter((template) => template.is_active);
    const known = new Set(activeChecklists.map((template) => template.name));
    const reusable = usedLabels.filter((label) => !known.has(label));

    return (
      <>
        <PageHeader title={title} backHref="/customers" description={description} />
        {convertingLine}
        <Progress current="maintenance" />
        {stepOneSummary}
        {stepPlanSummary}

        <form
          method="get"
          action="/customers/new"
          className="space-y-3 rounded-lg border border-line bg-white p-4"
        >
          <h2 className="font-heading text-sm font-bold text-ink">3. תחזוקה מונעת (לא חובה)</h2>
          <p className="text-sm text-muted">
            מה נבדק בכל ביקור, כל כמה זמן ובאיזו כמות — לפי מה שסוכם עם הלקוח. אפשר להשאיר ריק
            ולערוך בכרטיס הסניף.
          </p>
          <CarriedFields params={params} upTo="plan" />
          <HiddenField name="step" value="3" />
          <HiddenField name="mrows" value={mrows} />

          {rows.length === 0 ? (
            <Note>התוכנית מתחילה ריקה. הוסיפו שורה למטה, או המשיכו בלי שורות.</Note>
          ) : (
            <ul className="space-y-2">
              {rows.map((row, index) => (
                <li
                  key={`${row.l}-${String(index)}`}
                  className="flex min-h-[44px] items-center justify-between gap-3 rounded-md border border-line bg-base px-3 py-2"
                >
                  <span className="text-sm text-ink">{rowLine(row)}</span>
                  <button
                    type="submit"
                    name="remove"
                    value={String(index)}
                    className={buttonClass('secondary', 'sm')}
                  >
                    הסרה
                  </button>
                </li>
              ))}
            </ul>
          )}

          {problem !== null && <ErrorBox lines={[problem]} />}
          <div className="space-y-3 rounded-md border border-line p-3">
            <h3 className="font-heading text-sm font-bold text-ink">+ הוספת שורה</h3>
            <SelectField
              name="type_choice"
              label="סוג ציוד או ביקורת"
              defaultValue=""
              options={[{ value: '', label: 'בחרו סוג' }]}
              groups={[
                ...(activeChecklists.length > 0
                  ? [
                      {
                        label: 'בדיקות תחזוקה',
                        options: activeChecklists.map((template) => ({
                          value: `t:${template.id}`,
                          label: template.name,
                        })),
                      },
                    ]
                  : []),
                ...(reusable.length > 0
                  ? [
                      {
                        label: 'שימשו בעבר',
                        options: reusable.map((label) => ({ value: `l:${label}`, label })),
                      },
                    ]
                  : []),
                { label: 'אחר', options: [{ value: 'other', label: 'אחר — הקלדה חופשית' }] },
              ]}
            />
            <TextField name="new_label" label="סוג הציוד (למי שבחר אחר)" defaultValue="" />
            <div className="grid gap-3 sm:grid-cols-3">
              <NumberField name="new_quantity" label="כמות" kind="integer" defaultValue="1" />
              <SelectField
                name="new_frequency"
                label="כל כמה זמן"
                defaultValue="3"
                options={FREQUENCIES.map((months) => ({
                  value: String(months),
                  label: MAINTENANCE_FREQUENCY_LABELS[months] ?? '',
                }))}
              />
              <DateField
                name="new_anchor"
                label="תאריך התחלה (ריק = תחילת המסלול)"
                defaultValue=""
              />
            </div>
            <button type="submit" name="add" value="1" className={buttonClass('secondary', 'md')}>
              הוספת שורה
            </button>
          </div>

          <button type="submit" name="go" value="tech" className={buttonClass('primary', 'md')}>
            המשך — טכנאי קבוע
          </button>
        </form>
        <CancelLink href="/customers" />
      </>
    );
  }

  // stage === 'technician': the one POST.
  const rows = rowsFrom(params['mrows']);
  const { sameArea, otherAreas } = techniciansForArea(employees, stepOne.serviceArea);
  const maintenanceQuery = carriedQuery(params, 'maintenance');

  return (
    <>
      <PageHeader title={title} backHref="/customers" description={description} />
      {convertingLine}
      <Progress current="technician" />
      <FormError code={one(params['error'])} />
      {stepOneSummary}
      {stepPlanSummary}
      <StepSummary title="3. תחזוקה מונעת" editHref={`/customers/new?${maintenanceQuery}&step=3`}>
        {rows.length === 0 ? (
          <p className="text-sm text-muted">ללא שורות. אפשר להוסיף גם אחרי ההקמה, בכרטיס הסניף.</p>
        ) : (
          <ul className="space-y-1">
            {rows.map((row, index) => (
              <li key={`${row.l}-${String(index)}`} className="text-sm text-ink">
                {rowLine(row)}
              </li>
            ))}
          </ul>
        )}
      </StepSummary>

      <form action={finish} className="space-y-4 rounded-lg border border-line bg-white p-4">
        <HiddenField name="client_change_id" value={newChangeId()} />
        <HiddenField name="carried" value={maintenanceQuery} />
        {leadId !== '' && <HiddenField name="lead_id" value={leadId} />}
        {stepOne.existing ? (
          <HiddenField name="customer_id" value={stepOne.customerId ?? ''} />
        ) : (
          <>
            <HiddenField name="customer_name" value={stepOne.customerName ?? ''} />
            <HiddenField name="legal_name" value={stepOne.legalName ?? ''} />
          </>
        )}
        <HiddenField name="name" value={stepOne.name} />
        <HiddenField name="address" value={stepOne.address} />
        <HiddenField name="service_area" value={stepOne.serviceArea ?? ''} />
        <HiddenField name="contact_name" value={stepOne.contactName ?? ''} />
        <HiddenField name="contact_phone" value={stepOne.contactPhone ?? ''} />
        <HiddenField name="template_id" value={stepPlan.templateId ?? ''} />
        <HiddenField name="valid_from" value={stepPlan.validFrom} />
        <HiddenField name="visit_day" value={stepPlan.visitDay} />
        <HiddenField name="visit_time" value={stepPlan.visitTime} />
        <HiddenField name="mrows" value={JSON.stringify(rows)} />

        <div className="space-y-3">
          <h2 className="font-heading text-sm font-bold text-ink">4. טכנאי קבוע</h2>
          {sameArea.length > 0 && (
            <RadioGroupField
              name="default_technician_id"
              legend={`באזור ${stepOne.serviceArea ?? ''}`}
              defaultValue={sameArea[0]!.id}
              options={sameArea.map((employee) => ({
                value: employee.id,
                label: technicianLabel(employee),
              }))}
            />
          )}
          <RadioGroupField
            name="default_technician_id"
            legend={sameArea.length > 0 ? 'אזורים אחרים' : 'טכנאים'}
            defaultValue={sameArea.length > 0 ? '' : 'none'}
            options={[
              ...otherAreas.map((employee) => ({
                value: employee.id,
                label: technicianLabel(employee),
              })),
              {
                value: 'none',
                label: 'ללא טכנאי קבוע כרגע',
                description: 'הביקורים יחכו לשיבוץ ידני.',
              },
            ]}
            hint="הביקורים המתגלגלים של הסניף משובצים לטכנאי הקבוע אוטומטית. המשרד יכול לשנות ביקור בודד."
          />
        </div>

        {isOwner ? (
          <div className="group space-y-3 rounded-md border border-line p-3">
            <CheckboxField
              name="has_contract_terms"
              value="1"
              label="לסניף יש תנאי חוזה מיוחדים (חלון שירות, כיסוי לילה או תעריף חירום מוסכם)"
            />
            <div className="hidden space-y-3 group-has-[input[name=has_contract_terms]:checked]:block">
              <ContractTermsFields latest={null} />
              <Note>תנאי החוזה נכנסים לתוקף באותו יום כמו המסלול.</Note>
            </div>
          </div>
        ) : (
          <Note>תנאי חוזה מיוחדים לסניף נקבעים על ידי ההנהלה, בכרטיס הסניף.</Note>
        )}

        <SubmitButton label={leadId === '' ? 'סיום — הקמת הלקוח' : 'סיום ההקמה והמרת הליד'} />
      </form>
      <CancelLink href="/customers" />
    </>
  );
}

function ErrorBox({ lines }: { lines: readonly string[] }) {
  return (
    <section className="mb-4 rounded-lg border border-err-border bg-err-bg p-4 text-sm">
      {lines.map((line) => (
        <p key={line} className="font-heading font-bold text-err-text">
          {line}
        </p>
      ))}
    </section>
  );
}
