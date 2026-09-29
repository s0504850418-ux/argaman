import { revalidatePath } from 'next/cache';
import Link from 'next/link';
import { redirect } from 'next/navigation';

import {
  convertLead,
  createSite,
  createSiteContractTerms,
  getLead,
  listCustomers,
  listEmployees,
  listPlanTemplates,
  listServiceAreas,
} from '@argaman/api-client';
import type {
  CustomerSummary,
  EmployeeSummary,
  LeadDetail,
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
 * (owner instruction, round 2a item 9, 2026-09-29).
 *
 * Three steps on one screen, with the progress on top: (1) the customer and
 * the branch — name, address, the service area (required) and the branch's
 * contact; (2) the plan, required — one of the price list's packages, the
 * date it starts, the weekday and hour of its visits, and for management the
 * contract terms; (3) the regular technician, those of the branch's area
 * first. "סיום" sends it all as one `POST /sites`, which makes the customer,
 * the site, the plan and its visits in one transaction and gives the visits
 * to the regular technician. The old form, which made a customer with no
 * plan, is gone.
 *
 * Nothing on this interface runs in the browser, so step 1 is a GET form: it
 * carries what was typed back to this page, which then lists the technicians
 * of the chosen area first. Steps 2 and 3 are the one form that finishes.
 *
 * Round 2b (DECISIONS.md §5 and §26, amended 2026-09-29): converting a lead
 * ("המרה ללקוח") comes through this same wizard, prefilled from the lead by
 * the entry link's GET params plus `lead_id`, which rides every step. With a
 * `lead_id`, "סיום" calls `POST /leads/:id/convert` — the same set-up, in
 * one transaction, that also stamps the lead converted — instead of `POST
 * /sites`. The old plan-less conversion form is gone.
 */

interface StepOne {
  existing: boolean;
  customerId: string | null;
  customerName: string | null;
  legalName: string | null;
  name: string;
  address: string;
  serviceArea: string | null;
  contactName: string | null;
  contactPhone: string | null;
}

type Params = Record<string, string | undefined>;

function stepOneFrom(params: Params): StepOne {
  const tidy = (value: string | undefined) => {
    const trimmed = (value ?? '').trim();
    return trimmed === '' ? null : trimmed;
  };
  return {
    existing: params['existing'] === '1' || tidy(params['customer_id']) !== null,
    customerId: tidy(params['customer_id']),
    customerName: tidy(params['customer_name']),
    legalName: tidy(params['legal_name']),
    name: (params['name'] ?? '').trim(),
    address: (params['address'] ?? '').trim(),
    serviceArea: resolveServiceAreaChoice(
      params['service_area'] ?? '',
      params['service_area_new'] ?? '',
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
  if (step.name === '') problems.push('שם הסניף הוא שדה חובה.');
  if (step.address === '') problems.push('כתובת היא שדה חובה.');
  if (step.serviceArea === null) problems.push('אזור שירות הוא שדה חובה.');
  return problems;
}

/** Step 1's values as a query, to return to it for editing. */
function stepOneQuery(params: Params): string {
  const query = new URLSearchParams();
  for (const key of [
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
    // The lead this wizard is converting, when it is (round 2b).
    'lead_id',
  ]) {
    const value = params[key];
    if (value !== undefined && value !== '') query.set(key, value);
  }
  return query.toString();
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
 * "סיום": the customer, the site, the first plan with its visits and the
 * regular technician, in one request; then, for management, the contract
 * terms, which are a separate version under their own permission.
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
  const back = `/customers/new?${textField(formData, 'step_one')}&step=2`;
  let siteId = '';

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

    if (leadId === '') {
      const created = await createSite(
        client,
        {
          customer_id: optionalTextField(formData, 'customer_id'),
          customer_name: optionalTextField(formData, 'customer_name'),
          legal_name: optionalTextField(formData, 'legal_name'),
          name: textField(formData, 'name'),
          address: textField(formData, 'address'),
          service_area: optionalTextField(formData, 'service_area'),
          contact_name: optionalTextField(formData, 'contact_name'),
          contact_phone: optionalTextField(formData, 'contact_phone'),
          default_technician_id: technician === '' || technician === 'none' ? null : technician,
          plan,
        },
        { idempotencyKey },
      );
      siteId = created.id;
    } else {
      const converted = await convertLead(
        client,
        leadId,
        {
          customer_id: optionalTextField(formData, 'customer_id'),
          customer_name: optionalTextField(formData, 'customer_name'),
          legal_name: optionalTextField(formData, 'legal_name'),
          site_name: textField(formData, 'name'),
          site_address: textField(formData, 'address'),
          service_area: optionalTextField(formData, 'service_area'),
          contact_name: optionalTextField(formData, 'contact_name'),
          contact_phone: optionalTextField(formData, 'contact_phone'),
          default_technician_id: technician === '' || technician === 'none' ? null : technician,
          plan,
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

function Progress({ current, done }: { current: SetupStep; done: readonly SetupStep[] }) {
  return (
    <ol className="mb-4 flex flex-wrap gap-2" aria-label="שלבי ההקמה">
      {SETUP_STEPS.map((step, index) => {
        const isDone = done.includes(step.key);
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

export default async function NewCustomerPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const actor = await currentActor();
  if (!hasRole(actor, ['owner_admin', 'office_staff'])) {
    return <BlockedNotice title="הקמת לקוח" detail="הקמת לקוח וסניף היא להנהלה ולמשרד בלבד." />;
  }
  const isOwner = hasRole(actor, ['owner_admin']);
  const leadId = (params['lead_id'] ?? '').trim();
  const stepOne = stepOneFrom(params);
  const problems = params['step'] === '2' ? stepOneProblems(stepOne) : [];
  const onStepTwo = params['step'] === '2' && problems.length === 0;

  let customers: CustomerSummary[] = [];
  let areas: string[] = [];
  let templates: PlanTemplate[] = [];
  let employees: EmployeeSummary[] = [];
  let lead: LeadDetail | null = null;
  try {
    const client = serverApiClient();
    [customers, areas, templates, employees, lead] = await Promise.all([
      stepOne.existing
        ? listCustomers(client, { status: 'active', limit: 200 }).then((page) => page.items)
        : Promise.resolve([]),
      listServiceAreas(client).catch(() => []),
      onStepTwo ? listPlanTemplates(client) : Promise.resolve([]),
      onStepTwo ? listEmployees(client) : Promise.resolve([]),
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

  // A lead usually becomes a new customer, but the old conversion form also
  // opened a branch under an existing one; this keeps that door.
  const toggleExistingHref = (() => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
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

  if (!onStepTwo) {
    return (
      <>
        <PageHeader
          title={title}
          backHref="/customers"
          description="שלושה שלבים: לקוח וסניף, מסלול, טכנאי קבוע. אי אפשר לסיים בלי מסלול."
        />
        {convertingLine}
        <Progress current="site" done={[]} />
        <FormError code={params['error']} />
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
            </>
          )}
          <TextField name="name" label="שם הסניף" required defaultValue={stepOne.name} />
          <TextField name="address" label="כתובת" required defaultValue={stepOne.address} />
          <ServiceAreaField
            name="service_area"
            label="אזור שירות (חובה)"
            areas={areas}
            current={stepOne.serviceArea}
            required
          />
          <TextField
            name="contact_name"
            label="איש קשר בסניף"
            defaultValue={stepOne.contactName ?? ''}
          />
          <TextField
            name="contact_phone"
            label="טלפון איש הקשר"
            defaultValue={stepOne.contactPhone ?? ''}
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

  const active = templates.filter((template) => template.is_active);
  const { sameArea, otherAreas } = techniciansForArea(employees, stepOne.serviceArea);
  const today = businessDate(new Date());
  const query = stepOneQuery(params);

  return (
    <>
      <PageHeader
        title={title}
        backHref="/customers"
        description="שלושה שלבים: לקוח וסניף, מסלול, טכנאי קבוע. אי אפשר לסיים בלי מסלול."
      />
      {convertingLine}
      <Progress current="plan" done={['site']} />
      <FormError code={params['error']} />

      <section className="mb-4 rounded-lg border border-line bg-white p-4">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="font-heading text-sm font-bold text-ink">1. לקוח וסניף</h2>
          <Link
            href={`/customers/new?${query}`}
            className="font-heading text-sm font-bold text-blue-deep hover:text-blue"
          >
            עריכה
          </Link>
        </div>
        <FieldGrid>
          <Field
            label="לקוח"
            value={
              stepOne.existing
                ? (chosenCustomer?.name ?? 'לקוח קיים')
                : (stepOne.customerName ?? '')
            }
          />
          <Field label="סניף" value={stepOne.name} />
          <Field label="כתובת" value={stepOne.address} />
          <Field label="אזור שירות" value={stepOne.serviceArea ?? ''} />
          <Field
            label="איש קשר"
            value={
              [stepOne.contactName, stepOne.contactPhone]
                .filter((part) => part !== null)
                .join(' · ') || '—'
            }
          />
        </FieldGrid>
      </section>

      <form action={finish} className="space-y-4 rounded-lg border border-line bg-white p-4">
        <HiddenField name="client_change_id" value={newChangeId()} />
        <HiddenField name="step_one" value={query} />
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

        <div className="space-y-3">
          <h2 className="font-heading text-sm font-bold text-ink">2. מסלול (חובה)</h2>
          {active.length === 0 ? (
            <Note>אין מסלולים פעילים במחירון. יש להוסיף מסלול במסך המחירון לפני הקמת לקוח.</Note>
          ) : (
            <RadioGroupField
              name="template_id"
              legend="מסלול מהמחירון"
              defaultValue=""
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
            defaultValue={today}
            min={today}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <SelectField
              name="visit_day"
              label="יום הביקור הקבוע"
              required
              defaultValue="0"
              options={VISIT_DAYS.map((day) => ({ value: String(day.value), label: day.label }))}
            />
            <TimeField
              name="visit_time"
              label="שעת הביקור"
              required
              defaultValue={DEFAULT_VISIT_START}
            />
          </div>
          <Note>
            הביקורים המתגלגלים של הסניף נקבעים מהמסלול: מספר הביקורים בחודש לפי המסלול, ביום ובשעה
            שנבחרו.
          </Note>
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
        </div>

        <div className="space-y-3">
          <h2 className="font-heading text-sm font-bold text-ink">3. טכנאי קבוע</h2>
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
