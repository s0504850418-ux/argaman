import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { listLeadImports, previewLeadImport } from '@argaman/api-client';
import type { LeadImportRun } from '@argaman/api-client';

import {
  Card,
  CancelLink,
  DataTable,
  ErrorPanel,
  FormError,
  LinkButton,
  PageHeader,
  RowLink,
  Section,
  StatusBadge,
  SubmitButton,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatInstant, orDash } from '@/lib/format';
import { runAction, withError } from '@/lib/forms';
import { IMPORT_STATUS_LABELS, labelFor } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * Importing leads from the temporary CRM. `docs/TEMP_CRM_IMPORT_CONTRACT.md`.
 *
 * Two files, read here and sent to the API as text, because they are CSV and
 * small and because the API keeps them on the run so the confirmation imports
 * exactly what was previewed. This screen only ever starts a preview; nothing
 * it does writes a lead. The run screen is where a person reads the plan and,
 * if it is clean, confirms it.
 */

const IMPORT = '/crm/import';

/** The one temporary tool the contract is written for. */
const EXTERNAL_SOURCE = 'airtable';

async function preview(formData: FormData) {
  'use server';

  const leads = formData.get('leads');
  if (!(leads instanceof File) || leads.size === 0) {
    redirect(withError(IMPORT, 'VALIDATION_FAILED'));
  }
  const activitiesEntry = formData.get('activities');
  const activities =
    activitiesEntry instanceof File && activitiesEntry.size > 0 ? activitiesEntry : null;

  const leadsCsv = await leads.text();
  const activitiesCsv = activities === null ? null : await activities.text();
  let runId = '';

  const failure = await runAction(async () => {
    const run = await previewLeadImport(serverApiClient(), {
      external_source: EXTERNAL_SOURCE,
      leads_file_name: leads.name,
      activities_file_name: activities?.name ?? null,
      leads_csv: leadsCsv,
      activities_csv: activitiesCsv,
    });
    runId = run.id;
  });

  revalidatePath(IMPORT);

  // A refusal reopens the upload step, so the reason is read beside it.
  if (failure !== null) redirect(withError(`${IMPORT}?new=1`, failure));
  redirect(`${IMPORT}/${runId}`);
}

export default async function LeadImportPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; new?: string }>;
}) {
  const params = await searchParams;
  const adding = params.new === '1';
  const actor = await currentActor();

  if (!hasRole(actor, ['owner_admin'])) {
    return (
      <>
        <PageHeader title="ייבוא לידים" backHref="/crm" backLabel="חזרה ללידים" />
        <Card>
          <p className="text-sm text-muted">ייבוא לידים פתוח להנהלה בלבד.</p>
        </Card>
      </>
    );
  }

  let runs: LeadImportRun[];
  try {
    runs = (await listLeadImports(serverApiClient(), { limit: 50 })).items;
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const columns: readonly Column<LeadImportRun>[] = [
    {
      header: 'קובץ הלידים',
      cell: (run) => <RowLink href={`${IMPORT}/${run.id}`} label={orDash(run.leads_file_name)} />,
    },
    { header: 'קובץ הפעילויות', cell: (run) => orDash(run.activities_file_name) },
    {
      header: 'מצב',
      cell: (run) => (
        <StatusBadge status={run.status} label={labelFor(IMPORT_STATUS_LABELS, run.status)} />
      ),
    },
    {
      header: 'לידים',
      cell: (run) =>
        `${String(run.summary.leads.would_create)} חדשים · ${String(run.summary.leads.would_update)} עדכונים · ${String(run.summary.leads.would_skip)} ללא שינוי · ${String(run.summary.leads.invalid)} שגויים`,
    },
    { header: 'הורץ', cell: (run) => formatInstant(run.created_at) },
    { header: 'יובא', cell: (run) => formatInstant(run.imported_at) },
  ];

  return (
    <>
      <PageHeader
        title="ייבוא לידים מה־CRM הזמני"
        description="שני קבצי CSV, תצוגה מקדימה, ואישור. שום ליד אינו נכתב לפני שאדם ראה מה ייכתב."
        backHref="/crm"
        backLabel="חזרה ללידים"
        {...(adding ? {} : { actions: <LinkButton href={`${IMPORT}?new=1`} label="ייבוא חדש" /> })}
      />

      <FormError code={params.error} />

      {/* Opened from the button at the top — the round-2c step pattern. */}
      {adding && (
        <Section title="תצוגה מקדימה של ייבוא חדש">
          {/*
            Not a FormCard: this one needs multipart encoding to carry the files
            themselves, and the kit's form helper does not set it.
          */}
          <form
            action={preview}
            encType="multipart/form-data"
            className="space-y-3 rounded-lg border border-line bg-white p-4"
          >
            <h2 className="text-sm font-semibold">הקבצים מהייצוא</h2>
            <p className="text-xs text-muted">
              העמודות, הערכים והתאריכים מוגדרים ב־docs/TEMP_CRM_IMPORT_CONTRACT.md, ותבניות לדוגמה
              נמצאות ב־docs/templates/temp-crm. עמודה שאינה בחוזה, מקור או שלב שאינם ברשימה, ותאריך
              ללא אזור זמן — כולם נדחים עם מספר השורה, ולא מנוחשים.
            </p>

            <label className="block text-sm">
              <span className="mb-1 block">leads.csv (חובה)</span>
              <input
                type="file"
                name="leads"
                accept=".csv,text/csv"
                required
                className="w-full rounded-md border border-sand bg-white px-3 py-2 text-sm"
              />
            </label>

            <label className="block text-sm">
              <span className="mb-1 block">activities.csv (לא חובה)</span>
              <input
                type="file"
                name="activities"
                accept=".csv,text/csv"
                className="w-full rounded-md border border-sand bg-white px-3 py-2 text-sm"
              />
            </label>

            <SubmitButton label="תצוגה מקדימה" />
          </form>
          <CancelLink href={IMPORT} />
        </Section>
      )}

      <Section title="ריצות קודמות">
        <DataTable
          columns={columns}
          rows={runs}
          rowKey={(run) => run.id}
          empty="לא הורצו ייבואים עדיין."
        />
      </Section>
    </>
  );
}
