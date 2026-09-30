import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  confirmImportBatch,
  getImportBatch,
  parseImportBatch,
  previewImportBatch,
} from '@argaman/api-client';
import type { ImportRowError } from '@argaman/api-client';

import {
  Badge,
  BlockedNotice,
  Card,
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
  StatusBadge,
  SubmitButton,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatInstant, formatMoney, orDash } from '@/lib/format';
import { runAction, textField, withDone, withError } from '@/lib/forms';
import { IMPORT_STATUS_LABELS, labelFor } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * One import batch, one stage at a time.
 *
 * Doc 2 §12 requires a person between the stages, so no action here chains
 * two: parsing does not preview, previewing does not confirm, and each one
 * leaves its result on the batch for the next screen to read. That is also why
 * a total and a row count travel with the confirmation — agreeing to an import
 * means agreeing to one specific file, not to whatever is in storage by then.
 *
 * A file with one bad row imports nothing. The errors are listed by line so
 * the file can be fixed and sent again, which is the whole point of refusing
 * a partial import.
 */

function batchHref(id: string): string {
  return `/expenses/imports/${id}`;
}

/** Reads the error list off the batch without trusting its shape. */
function errorsOf(report: unknown): ImportRowError[] {
  if (typeof report !== 'object' || report === null) return [];
  const errors = (report as { errors?: unknown }).errors;
  return Array.isArray(errors) ? (errors as ImportRowError[]) : [];
}

async function parse(formData: FormData) {
  'use server';

  const id = textField(formData, 'batch_id');
  let errorCount = 0;

  const failure = await runAction(async () => {
    const result = await parseImportBatch(serverApiClient(), id);
    errorCount = result.error_count;
  });

  revalidatePath(batchHref(id));

  if (failure !== null) redirect(withError(batchHref(id), failure));
  redirect(`${withDone(batchHref(id))}&errors=${String(errorCount)}&stage=parse`);
}

async function preview(formData: FormData) {
  'use server';

  const id = textField(formData, 'batch_id');
  let total = '';
  let rows = 0;

  const failure = await runAction(async () => {
    const result = await previewImportBatch(serverApiClient(), id);
    total = result.total_amount;
    rows = result.row_count;
  });

  revalidatePath(batchHref(id));

  if (failure !== null) redirect(withError(batchHref(id), failure));
  redirect(
    `${withDone(batchHref(id))}&stage=preview&rows=${String(rows)}&total=${encodeURIComponent(total)}`,
  );
}

async function confirm(formData: FormData) {
  'use server';

  const id = textField(formData, 'batch_id');
  const expected = textField(formData, 'expected_row_count');
  let imported = 0;
  let total = '';

  const failure = await runAction(async () => {
    const result = await confirmImportBatch(serverApiClient(), id, {
      expected_row_count: Number(expected),
      // Sent only when the person ticked it after reading the warning (§40).
      confirm_duplicate: formData.get('confirm_duplicate') === '1',
    });
    imported = result.rows_imported;
    total = result.total_amount;
  });

  revalidatePath(batchHref(id));
  revalidatePath('/expenses');

  if (failure !== null) redirect(withError(batchHref(id), failure));
  redirect(
    `${withDone(batchHref(id))}&stage=confirm&rows=${String(imported)}&total=${encodeURIComponent(total)}`,
  );
}

export default async function ImportBatchPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    error?: string;
    done?: string;
    stage?: string;
    errors?: string;
    rows?: string;
    total?: string;
    uploaded?: string;
  }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const actor = await currentActor();

  if (!hasRole(actor, ['owner_admin'])) {
    return (
      <>
        <PageHeader title="ייבוא" backHref="/expenses/imports" backLabel="חזרה לייבואים" />
        <Card>
          <p className="text-sm text-muted">ייבוא הוצאות פתוח להנהלה בלבד.</p>
        </Card>
      </>
    );
  }

  try {
    const batch = await getImportBatch(serverApiClient(), id);
    const errors = errorsOf(batch.error_report);

    const errorColumns: readonly Column<ImportRowError>[] = [
      { header: 'שורה', cell: (row) => String(row.row), numeric: true },
      { header: 'עמודה', cell: (row) => row.column },
      { header: 'מה לא תקין', cell: (row) => row.message },
    ];

    const doneMessage =
      query.done !== '1'
        ? undefined
        : query.stage === 'parse'
          ? query.errors === '0'
            ? 'הקובץ נקרא ונמצא תקין.'
            : `הקובץ נקרא ונמצאו בו ${query.errors ?? '0'} שגיאות. תקנו אותן והעלו קובץ מתוקן.`
          : query.stage === 'preview'
            ? `תצוגה מקדימה: ${query.rows ?? '0'} שורות, סך ${formatMoney(query.total ?? null)}.`
            : query.stage === 'confirm'
              ? `הייבוא הושלם: ${query.rows ?? '0'} הוצאות נרשמו, סך ${formatMoney(query.total ?? null)}.`
              : 'הפעולה בוצעה.';

    return (
      <>
        <PageHeader
          title={orDash(batch.original_file_name)}
          backHref="/expenses/imports"
          backLabel="חזרה לייבואים"
          actions={
            <StatusBadge
              status={batch.status}
              label={labelFor(IMPORT_STATUS_LABELS, batch.status)}
            />
          }
        />

        <FormError code={query.error} />
        <FormSuccess message={doneMessage} />

        {query.uploaded === '0' && (
          <BlockedNotice
            title="הקובץ לא נכתב לאחסון"
            detail="שורת הייבוא נוצרה, אך העלאת הקובץ עצמו לא הושלמה — ייתכן ששירות האחסון אינו מוגדר בסביבה הזו. בלי הקובץ שלב הבדיקה ייכשל. נסו להעלות שוב."
          />
        )}

        <Card>
          <FieldGrid>
            <Field label="הועלה" value={formatInstant(batch.uploaded_at)} />
            <Field
              label="שורות שנקראו"
              value={batch.row_count === null ? 'טרם נבדק' : String(batch.row_count)}
            />
            <Field label="שגיאות" value={String(errors.length)} />
            <Field label="אושר" value={formatInstant(batch.confirmed_at)} />
            <Field label="יובא" value={formatInstant(batch.imported_at)} />
            {(batch.duplicate_confirmed_at ?? null) !== null && (
              <Field
                label="ייבוא חוזר אושר"
                value={`${formatInstant(batch.duplicate_confirmed_at ?? null)} · ${orDash(batch.duplicate_confirmed_by_name ?? null)}`}
              />
            )}
          </FieldGrid>
        </Card>

        <Section
          title="שלבי הייבוא"
          description="כל שלב נפרד ומחייב החלטה של אדם. אין קיצור דרך משלב אחד לאחר — מוצג רק השלב שעל הפרק, והשלבים שהושלמו נשארים כשורות."
        >
          <div className="space-y-3">
            {/* Stage 1 — parse. Active only while nothing has been checked. */}
            {batch.status === 'uploaded' ? (
              <FormCard
                title="1 · בדיקת הקובץ"
                description="קריאת הקובץ ובדיקת כל שורה. גם אחרי שורה שגויה הבדיקה ממשיכה, כדי שתקבלו את כל הרשימה בבת אחת."
                action={parse}
              >
                <HiddenField name="batch_id" value={batch.id} />
                <SubmitButton label="בדיקה" />
              </FormCard>
            ) : (
              <DoneStage
                title="1 · בדיקת הקובץ"
                failed={batch.status === 'failed'}
                detail={
                  batch.status === 'failed'
                    ? `נמצאו ${String(errors.length)} שגיאות — הרשימה למטה.`
                    : `הקובץ נקרא ונמצא תקין${batch.row_count === null ? '' : ` · ${String(batch.row_count)} שורות`}.`
                }
              />
            )}

            {/* Stage 2 — preview. Opens once the file passed its check. */}
            {batch.status === 'validated' ? (
              <FormCard
                title="2 · תצוגה מקדימה"
                description="הקובץ נקרא שוב ומוצג הסכום הכולל שאתם עומדים לאשר."
                action={preview}
              >
                <HiddenField name="batch_id" value={batch.id} />
                <SubmitButton label="תצוגה מקדימה" />
              </FormCard>
            ) : batch.status === 'previewed' ||
              batch.status === 'confirmed' ||
              batch.status === 'imported' ? (
              <DoneStage
                title="2 · תצוגה מקדימה"
                detail={`הוצגו ${batch.row_count === null ? '' : `${String(batch.row_count)} `}שורות והסכום הכולל.`}
              />
            ) : null}

            {/*
             * Stage 3 — offered only on a previewed batch (release gates,
             * item 22). The API refuses every other state anyway; showing the
             * button there invited a click that could only fail.
             */}
            {batch.status === 'previewed' ? (
              <FormCard
                title="3 · אישור וייבוא"
                description="האישור תקף למספר השורות שראיתם. אם הקובץ השתנה מאז, הבקשה תידחה."
                action={confirm}
              >
                <HiddenField name="batch_id" value={batch.id} />
                <HiddenField
                  name="expected_row_count"
                  value={batch.row_count === null ? '0' : String(batch.row_count)}
                />
                <p className="text-xs text-muted">
                  {batch.row_count === null
                    ? 'יש לבדוק את הקובץ תחילה.'
                    : `אישור ייבוא של ${String(batch.row_count)} שורות.`}
                </p>
                {(batch.duplicate_warning ?? null) !== null && (
                  <>
                    <p className="rounded-md bg-tint p-3 text-sm text-warn-text">
                      {batch.duplicate_warning} אם תמשיכו, ההוצאות ייכתבו פעם נוספת, וההחלטה נרשמת.
                    </p>
                    <CheckboxField
                      name="confirm_duplicate"
                      value="1"
                      label="קראתי, ואני מייבא את הקובץ הזה שוב"
                    />
                  </>
                )}
                <SubmitButton label="אישור וייבוא" />
              </FormCard>
            ) : batch.status === 'confirmed' || batch.status === 'imported' ? (
              <DoneStage
                title="3 · אישור וייבוא"
                detail={`הקובץ יובא: ${batch.row_count === null ? '' : `${String(batch.row_count)} הוצאות נרשמו. `}לייבוא נוסף יש להעלות קובץ חדש.`}
              />
            ) : (
              <Card>
                <p className="text-sm font-medium">
                  {batch.status === 'failed' ? 'מה עכשיו' : '3 · אישור וייבוא'}
                </p>
                <p className="mt-1 text-xs text-muted">
                  {batch.status === 'failed'
                    ? 'קובץ עם שורה שגויה אחת אינו מיובא כלל. תקנו את השורות שלמטה והעלו קובץ מתוקן.'
                    : 'האישור נפתח אחרי בדיקה ותצוגה מקדימה.'}
                </p>
              </Card>
            )}
          </div>
        </Section>

        <Section
          title="שגיאות בקובץ"
          description="קובץ עם שורה שגויה אחת אינו מיובא חלקית. תקנו והעלו מחדש."
        >
          <DataTable
            columns={errorColumns}
            rows={errors}
            rowKey={(row) => `${String(row.row)}-${row.column}-${row.code}`}
            empty="לא נמצאו שגיאות בקובץ."
          />
        </Section>
      </>
    );
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }
}

/** A stage that has run: one quiet row, its result in a sentence. */
function DoneStage({
  title,
  detail,
  failed = false,
}: {
  title: string;
  detail: string;
  failed?: boolean;
}) {
  return (
    <div className="flex min-h-[44px] items-center justify-between gap-3 rounded-md border border-line bg-white px-3.5 py-1.5">
      <span className="min-w-0">
        <span className="block font-heading text-sm font-bold text-ink">{title}</span>
        <span className="block text-xs text-placeholder">{detail}</span>
      </span>
      {failed ? <Badge label="נכשל" tone="danger" /> : <Badge label="הושלם" tone="positive" />}
    </div>
  );
}
