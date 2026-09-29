import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { createPlanTemplate, listPlanTemplates, updatePlanTemplate } from '@argaman/api-client';
import type { PlanTemplate } from '@argaman/api-client';
import { SOS_HOURLY_RATE_OPTIONS } from '@argaman/shared-types';

import {
  Badge,
  CancelLink,
  CheckboxField,
  DataTable,
  ErrorPanel,
  FormCard,
  FormError,
  FormSuccess,
  HiddenField,
  LinkButton,
  Note,
  NumberField,
  PageHeader,
  Section,
  SubmitButton,
  TextField,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatAmount, formatMoney } from '@/lib/format';
import {
  booleanField,
  moneyField,
  optionalMoneyField,
  runAction,
  textField,
  withDone,
  withError,
} from '@/lib/forms';

export const dynamic = 'force-dynamic';

/**
 * The plan catalog — the packages the business sells (DECISIONS.md §29).
 *
 * A site's plan is filled in from one of these on the site's plan screen, so
 * nobody types visits, hours and a price by hand per site. Editing a package
 * here changes the next plan made from it and never one already agreed: a
 * site plan is a snapshot, and its history stays what the customer signed.
 *
 * The office reads the list; management edits it (routes/plan-templates.ts).
 * A package is retired rather than deleted, because the plans made from it
 * still name it.
 */

const PATH = '/plan-templates';

async function create(formData: FormData) {
  'use server';

  const failure = await runAction(async () => {
    await createPlanTemplate(serverApiClient(), {
      name: textField(formData, 'name'),
      visits_per_month: Number(textField(formData, 'visits_per_month')),
      hours_per_visit: textField(formData, 'hours_per_visit'),
      monthly_price: moneyField(formData, 'monthly_price'),
      sos_hourly_rate: optionalMoneyField(formData, 'sos_hourly_rate'),
    });
  });

  revalidatePath(PATH);

  // A refusal reopens the form, so the reason is read beside it.
  if (failure !== null) redirect(withError(`${PATH}?new=1`, failure));
  redirect(withDone(PATH));
}

async function update(formData: FormData) {
  'use server';

  const failure = await runAction(async () => {
    await updatePlanTemplate(serverApiClient(), textField(formData, 'template_id'), {
      name: textField(formData, 'name'),
      visits_per_month: Number(textField(formData, 'visits_per_month')),
      hours_per_visit: textField(formData, 'hours_per_visit'),
      monthly_price: moneyField(formData, 'monthly_price'),
      sos_hourly_rate: optionalMoneyField(formData, 'sos_hourly_rate'),
      is_active: booleanField(formData, 'is_active'),
    });
  });

  revalidatePath(PATH);

  if (failure !== null) redirect(withError(PATH, failure));
  redirect(withDone(PATH));
}

const SOS_HINT = `התעריפים בשימוש: ${SOS_HOURLY_RATE_OPTIONS.map((rate) => formatAmount(rate)).join(' · ')}. ריק = קריאת חירום במסלול לא תחויב.`;

/** The same six fields for a new package and for an existing one. */
function TermsFields({ template }: { template?: PlanTemplate }) {
  return (
    <>
      <TextField name="name" label="שם המסלול" required defaultValue={template?.name ?? ''} />
      <NumberField
        name="visits_per_month"
        label="ביקורים בחודש"
        kind="integer"
        required
        defaultValue={template === undefined ? '' : String(template.visits_per_month)}
        hint="2 = כל שבועיים, 4 = שבועי"
      />
      <NumberField
        name="hours_per_visit"
        label="שעות לביקור"
        kind="decimal"
        required
        defaultValue={template?.hours_per_visit ?? ''}
        hint="למשל 2.00"
      />
      <NumberField
        name="monthly_price"
        label="מחיר חודשי, לפני מע״מ"
        kind="decimal"
        required
        defaultValue={formatAmount(template?.monthly_price)}
        hint="למשל 2,400"
      />
      <NumberField
        name="sos_hourly_rate"
        label="דמי קריאת חירום"
        kind="decimal"
        defaultValue={formatAmount(template?.sos_hourly_rate)}
        hint={SOS_HINT}
      />
    </>
  );
}

export default async function PlanTemplatesPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; done?: string; new?: string }>;
}) {
  const params = await searchParams;
  const adding = params.new === '1';
  const actor = await currentActor();
  const mayEdit = hasRole(actor, ['owner_admin']);

  let templates: PlanTemplate[];
  try {
    templates = await listPlanTemplates(serverApiClient());
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const columns: readonly Column<PlanTemplate>[] = [
    { header: 'מסלול', cell: (template) => template.name },
    {
      header: 'ביקורים בחודש',
      cell: (template) => String(template.visits_per_month),
      numeric: true,
    },
    { header: 'שעות לביקור', cell: (template) => template.hours_per_visit, numeric: true },
    {
      header: 'מחיר חודשי',
      cell: (template) => formatMoney(template.monthly_price),
      numeric: true,
    },
    {
      header: 'דמי קריאת חירום',
      cell: (template) =>
        template.sos_hourly_rate === null ? 'לא הוגדר' : formatMoney(template.sos_hourly_rate),
      numeric: true,
    },
    {
      header: 'מצב',
      cell: (template) =>
        template.is_active ? (
          <Badge label="פעיל" tone="positive" />
        ) : (
          <Badge label="הושבת" tone="neutral" />
        ),
    },
  ];

  return (
    <>
      <PageHeader
        title="מחירון מסלולים"
        description="המסלולים שהעסק מוכר. כל המחירים לפני מע״מ."
        {...(mayEdit && !adding
          ? { actions: <LinkButton href={`${PATH}?new=1`} label="מסלול חדש" /> }
          : {})}
      />

      <FormError code={params.error} />
      <FormSuccess message={params.done === '1' ? 'המחירון נשמר.' : undefined} />

      {/* Opened from the button at the top (owner instruction, part F). */}
      {mayEdit && adding && (
        <Section title="מסלול חדש">
          <FormCard title="הוספת מסלול למחירון" action={create}>
            <TermsFields />
            <SubmitButton label="הוספה" />
          </FormCard>
          <CancelLink href={PATH} />
        </Section>
      )}

      <DataTable
        columns={columns}
        rows={templates}
        rowKey={(template) => template.id}
        empty="לא הוגדרו מסלולים."
      />

      <Note>
        מסלול של סניף נבחר מהמחירון במסך המסלול של הסניף. שינוי כאן חל על המסלולים שייבחרו מעכשיו —
        מסלול שכבר נקבע לסניף, והחיובים שיצאו ממנו, נשארים כפי שסוכמו.
        {mayEdit ? '' : ' עריכת המחירון שמורה להנהלה.'}
      </Note>

      {mayEdit && (
        <Section
          title="עריכת מסלולים"
          description="מסלול שהושבת אינו מוצע יותר לסניפים, ונשאר על הסניפים שכבר נבחר להם."
        >
          <div className="grid gap-3 lg:grid-cols-2">
            {templates.map((template) => (
              <FormCard key={template.id} title={template.name} action={update}>
                <HiddenField name="template_id" value={template.id} />
                <TermsFields template={template} />
                <CheckboxField
                  name="is_active"
                  value="1"
                  label="פעיל — מוצע לסניפים"
                  defaultChecked={template.is_active}
                />
                <SubmitButton label="שמירת המסלול" />
              </FormCard>
            ))}
          </div>
        </Section>
      )}
    </>
  );
}
