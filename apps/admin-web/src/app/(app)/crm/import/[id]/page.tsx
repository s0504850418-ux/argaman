import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { confirmLeadImport, getLeadImport } from '@argaman/api-client';
import type { LeadImportRowResult } from '@argaman/api-client';

import {
  BlockedNotice,
  Card,
  CardGrid,
  DataTable,
  ErrorPanel,
  Field,
  FieldGrid,
  CheckboxField,
  FormCard,
  FormError,
  FormSuccess,
  HiddenField,
  PageHeader,
  Section,
  Stat,
  StatusBadge,
  SubmitButton,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatInstant, orDash } from '@/lib/format';
import { IMPORT_SOURCE_LABELS } from '@argaman/shared-types';

import { runAction, textField, withDone, withError } from '@/lib/forms';
import { IMPORT_STATUS_LABELS, labelFor } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * One import run: what it would do, or what it did.
 *
 * The errors come first, by row, because they are what the person fixes in
 * the export before running the preview again. The unmapped owners come
 * before the errors, because they are usually the whole list. The
 * confirmation form appears only on a clean preview, and it carries the row
 * count the person saw, so the API can refuse to import a file that changed.
 */

function runHref(id: string): string {
  return `/crm/import/${id}`;
}

async function confirm(formData: FormData) {
  'use server';

  const id = textField(formData, 'run_id');
  const expected = Number(textField(formData, 'expected_lead_rows'));

  const failure = await runAction(async () => {
    await confirmLeadImport(serverApiClient(), id, {
      expected_lead_rows: expected,
      // Sent only when the person ticked it after reading the warning (§40).
      confirm_duplicate: formData.get('confirm_duplicate') === '1',
    });
  });

  revalidatePath(runHref(id));
  revalidatePath('/crm');
  revalidatePath('/crm/leads');

  if (failure !== null) redirect(withError(runHref(id), failure));
  redirect(withDone(runHref(id)));
}

const ACTION_LABELS: Readonly<Record<string, string>> = {
  create: 'ייווצר',
  update: 'יעודכן',
  skip: 'ללא שינוי',
  error: 'שגיאה',
};

const FILE_LABELS: Readonly<Record<string, string>> = {
  leads: 'לידים',
  activities: 'פעילויות',
};

/** How many planned rows are listed; the counts above cover the rest. */
const MAX_LISTED = 300;

export default async function LeadImportRunPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; done?: string }>;
}) {
  const { id } = await params;
  const { error, done } = await searchParams;
  const actor = await currentActor();

  if (!hasRole(actor, ['owner_admin'])) {
    return (
      <>
        <PageHeader title="ריצת ייבוא" backHref="/crm/import" backLabel="חזרה לייבוא" />
        <Card>
          <p className="text-sm text-muted">ייבוא לידים פתוח להנהלה בלבד.</p>
        </Card>
      </>
    );
  }

  try {
    const run = await getLeadImport(serverApiClient(), id);
    const { summary } = run;
    const errors = run.results.filter((row) => row.action === 'error');
    const planned = run.results.filter((row) => row.action !== 'error');

    const errorColumns: readonly Column<LeadImportRowResult>[] = [
      { header: 'קובץ', cell: (row) => FILE_LABELS[row.file] ?? row.file },
      { header: 'שורה', cell: (row) => String(row.row), numeric: true },
      { header: 'מזהה חיצוני', cell: (row) => orDash(row.external_id) },
      {
        header: 'מה לא תקין',
        cell: (row) => (
          <ul className="space-y-0.5">
            {row.errors.map((issue) => (
              <li key={`${issue.column}-${issue.code}`}>
                <span className="font-mono text-xs">{issue.column}</span> — {issue.message}
              </li>
            ))}
          </ul>
        ),
      },
    ];

    const plannedColumns: readonly Column<LeadImportRowResult>[] = [
      { header: 'קובץ', cell: (row) => FILE_LABELS[row.file] ?? row.file },
      { header: 'שורה', cell: (row) => String(row.row), numeric: true },
      { header: 'מזהה חיצוני', cell: (row) => orDash(row.external_id) },
      { header: 'פעולה', cell: (row) => ACTION_LABELS[row.action] ?? row.action },
    ];

    return (
      <>
        <PageHeader
          title={run.status === 'imported' ? 'ייבוא שבוצע' : 'תצוגה מקדימה של ייבוא'}
          backHref="/crm/import"
          backLabel="חזרה לייבוא"
          actions={
            <StatusBadge status={run.status} label={labelFor(IMPORT_STATUS_LABELS, run.status)} />
          }
        />

        <FormError code={error} />
        <FormSuccess message={done === '1' ? 'הייבוא בוצע.' : undefined} />

        <Card>
          <FieldGrid>
            <Field label="קובץ הלידים" value={orDash(run.leads_file_name)} />
            <Field label="קובץ הפעילויות" value={orDash(run.activities_file_name)} />
            <Field label="מקור" value={labelFor(IMPORT_SOURCE_LABELS, run.external_source)} />
            <Field label="הורץ" value={formatInstant(run.created_at)} />
            <Field label="יובא" value={formatInstant(run.imported_at)} />
            {(run.duplicate_confirmed_at ?? null) !== null && (
              <Field
                label="ייבוא חוזר אושר"
                value={`${formatInstant(run.duplicate_confirmed_at ?? null)} · ${orDash(run.duplicate_confirmed_by_name ?? null)}`}
              />
            )}
          </FieldGrid>
        </Card>

        {/* The result report (Doc 2 §12): what the confirmation actually wrote. */}
        {run.status === 'imported' && summary.applied !== undefined && (
          <Section title="מה יובא בפועל">
            <CardGrid>
              <Stat label="לידים שנוצרו" value={String(summary.applied.leads_created)} />
              <Stat label="לידים שעודכנו" value={String(summary.applied.leads_updated)} />
              <Stat label="לידים ללא שינוי" value={String(summary.leads.would_skip)} />
              <Stat label="פעילויות שנוספו" value={String(summary.applied.activities_created)} />
              <Stat label="פעילויות שכבר היו" value={String(summary.activities.would_skip)} />
            </CardGrid>
          </Section>
        )}

        <Section title="לידים">
          <CardGrid>
            <Stat label="שורות" value={String(summary.leads.total)} />
            <Stat label="תקינות" value={String(summary.leads.valid)} />
            <Stat label="שגויות" value={String(summary.leads.invalid)} />
            <Stat label="ייווצרו" value={String(summary.leads.would_create)} />
            <Stat label="יעודכנו" value={String(summary.leads.would_update)} />
            <Stat label="ללא שינוי" value={String(summary.leads.would_skip)} />
          </CardGrid>
        </Section>

        <Section title="פעילויות">
          <CardGrid>
            <Stat label="שורות" value={String(summary.activities.total)} />
            <Stat label="תקינות" value={String(summary.activities.valid)} />
            <Stat label="שגויות" value={String(summary.activities.invalid)} />
            <Stat label="ייווצרו" value={String(summary.activities.would_create)} />
            <Stat label="כבר קיימות" value={String(summary.activities.would_skip)} />
          </CardGrid>
        </Section>

        {summary.unmapped_owners.length > 0 && (
          <Section title="אחראים שלא נמצאו">
            <BlockedNotice
              title="כתובות דוא״ל שאינן שייכות לעובד פעיל אחד במערכת"
              detail={`${summary.unmapped_owners.join(' · ')} — תקנו את הכתובת בייצוא או ברשומת העובד. שום ליד אינו משויך בניחוש.`}
            />
          </Section>
        )}

        {errors.length > 0 && (
          <Section
            title="שורות שנדחו"
            description="הקובץ מיובא במלואו או בכלל לא. תקנו את השורות האלה בייצוא והריצו תצוגה מקדימה מחדש."
          >
            <DataTable
              columns={errorColumns}
              rows={errors}
              rowKey={(row) => `${row.file}-${String(row.row)}`}
              empty=""
            />
          </Section>
        )}

        <Section title="אישור">
          {run.status === 'previewed' && summary.can_import ? (
            <FormCard
              title="ייבוא הקבצים שנבדקו"
              description={`ייווצרו ${String(summary.leads.would_create)} לידים, יעודכנו ${String(summary.leads.would_update)}, ו־${String(summary.leads.would_skip)} יישארו כפי שהם; ${String(summary.activities.would_create)} פעילויות יתווספו. הקבצים נבדקים שוב בתוך העסקה, ואם משהו השתנה — לא נכתב דבר.`}
              action={confirm}
            >
              <HiddenField name="run_id" value={run.id} />
              <HiddenField name="expected_lead_rows" value={String(summary.leads.total)} />
              {(run.duplicate_warning ?? null) !== null && (
                <>
                  <p className="rounded-md bg-tint p-3 text-sm text-warn-text">
                    {run.duplicate_warning} אפשר להמשיך — לידים שכבר יובאו לא ייווצרו שוב — אבל
                    ההחלטה נרשמת.
                  </p>
                  <CheckboxField
                    name="confirm_duplicate"
                    value="1"
                    label="קראתי, ואני מייבא את הקבצים האלה שוב"
                  />
                </>
              )}
              <SubmitButton label="ייבוא" />
            </FormCard>
          ) : run.status === 'imported' ? (
            <Card>
              <p className="text-sm">
                הייבוא בוצע. לייבוא נוסף — ייצוא חדש ותצוגה מקדימה חדשה; שורות שכבר יובאו יזוהו לפי
                המזהה החיצוני ולא ייווצרו שוב.
              </p>
            </Card>
          ) : (
            <BlockedNotice
              title="הריצה הזו אינה ניתנת לאישור."
              detail="קובץ עם שורה שגויה אחת אינו מיובא כלל. תקנו את הייצוא והעלו אותו מחדש לתצוגה מקדימה."
            />
          )}
        </Section>

        <Section
          title="מה יקרה לכל שורה"
          {...(planned.length > MAX_LISTED
            ? {
                description: `מוצגות ${String(MAX_LISTED)} השורות הראשונות מתוך ${String(planned.length)}.`,
              }
            : {})}
        >
          <DataTable
            columns={plannedColumns}
            rows={planned.slice(0, MAX_LISTED)}
            rowKey={(row) => `${row.file}-${String(row.row)}`}
            empty="אין שורות תקינות."
          />
        </Section>
      </>
    );
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }
}
