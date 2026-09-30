import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { listImportBatches, startExpenseImport } from '@argaman/api-client';
import type { ImportBatch } from '@argaman/api-client';
import { EXPENSE_IMPORT_MIME_TYPES } from '@argaman/shared-types';

import {
  CancelLink,
  Card,
  DataTable,
  ErrorPanel,
  FormError,
  FormSuccess,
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
import { runAction, textField, withError } from '@/lib/forms';
import { IMPORT_STATUS_LABELS, labelFor } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * Importing expenses from a spreadsheet.
 *
 * Doc 2 §12 makes this a sequence with a person in the middle: upload, parse,
 * validate, preview, errors, confirm, import. This screen is the first step
 * and the list of everything that has been through it.
 *
 * The file is sent to this server action and forwarded to the object store
 * from here, using the short-lived URL the API issued. That keeps the upload
 * credential on the server — the browser never receives a token that can write
 * to the bucket — and it is the reason the upload is a plain form rather than
 * a client-side component holding a signed URL.
 */

/** What a person may reasonably be sent as a spreadsheet, by extension. */
const FILE_ACCEPT = '.xlsx,.xls,.csv';

/** Keeps the declared type honest when a browser sends nothing useful. */
function mimeTypeFor(file: File): string {
  const declared = file.type;
  if ((EXPENSE_IMPORT_MIME_TYPES as readonly string[]).includes(declared)) return declared;

  const name = file.name.toLowerCase();
  if (name.endsWith('.csv')) return 'text/csv';
  if (name.endsWith('.xls')) return 'application/vnd.ms-excel';
  return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
}

async function startImport(formData: FormData) {
  'use server';

  const entry = formData.get('file');
  if (!(entry instanceof File) || entry.size === 0) {
    // A refusal reopens the upload step, so the reason is read beside it.
    redirect(withError('/expenses/imports?new=1', 'VALIDATION_FAILED'));
  }

  const file = entry;
  const declared = mimeTypeFor(file);
  let batchId = '';
  let uploaded = false;

  const failure = await runAction(async () => {
    const started = await startExpenseImport(serverApiClient(), {
      file_name:
        textField(formData, 'file_name') === '' ? file.name : textField(formData, 'file_name'),
      declared_mime_type: declared,
      file_size_bytes: file.size,
    });
    batchId = started.batch_id;

    if (started.upload_url !== null) {
      /*
       * The bytes go straight from here to the object store.
       *
       * A failure to place them is not a failure to create the batch: the row
       * exists either way, and the screen has to be able to say which of the
       * two happened. So this throws only on a network error, and a refusal
       * from the store is reported as an unplaced file rather than as a lost
       * import.
       */
      const response = await fetch(started.upload_url, {
        method: 'PUT',
        headers: { 'Content-Type': declared },
        body: await file.arrayBuffer(),
      });
      uploaded = response.ok;
    }
  });

  revalidatePath('/expenses/imports');

  if (failure !== null) redirect(withError('/expenses/imports?new=1', failure));
  redirect(`/expenses/imports/${batchId}?uploaded=${uploaded ? '1' : '0'}`);
}

export default async function ImportsPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; done?: string; new?: string }>;
}) {
  const params = await searchParams;
  const adding = params.new === '1';
  const actor = await currentActor();

  if (!hasRole(actor, ['owner_admin'])) {
    return (
      <>
        <PageHeader title="ייבוא הוצאות" backHref="/expenses" backLabel="חזרה להוצאות" />
        <Card>
          <p className="text-sm text-muted">ייבוא הוצאות פתוח להנהלה בלבד.</p>
        </Card>
      </>
    );
  }

  let batches: ImportBatch[];

  try {
    const page = await listImportBatches(serverApiClient(), { limit: 50 });
    batches = page.items;
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const columns: readonly Column<ImportBatch>[] = [
    {
      header: 'הקובץ',
      cell: (batch) => (
        <RowLink href={`/expenses/imports/${batch.id}`} label={orDash(batch.original_file_name)} />
      ),
    },
    {
      header: 'מצב',
      cell: (batch) => (
        <StatusBadge status={batch.status} label={labelFor(IMPORT_STATUS_LABELS, batch.status)} />
      ),
    },
    {
      header: 'שורות',
      cell: (batch) => (batch.row_count === null ? '—' : String(batch.row_count)),
      numeric: true,
    },
    { header: 'הועלה', cell: (batch) => formatInstant(batch.uploaded_at) },
    { header: 'אושר', cell: (batch) => formatInstant(batch.confirmed_at) },
    { header: 'יובא', cell: (batch) => formatInstant(batch.imported_at) },
  ];

  return (
    <>
      <PageHeader
        title="ייבוא הוצאות מאקסל"
        description="העלאה, בדיקה, תצוגה מקדימה, אישור, ייבוא. כל שלב נפרד, ובאמצע יושב אדם."
        backHref="/expenses"
        backLabel="חזרה להוצאות"
        {...(!adding
          ? {
              actions: <LinkButton href="/expenses/imports?new=1" label="העלאת קובץ חדש" />,
            }
          : {})}
      />

      <FormError code={params.error} />
      <FormSuccess message={params.done === '1' ? 'הקובץ נקלט.' : undefined} />

      {/* The upload opens from the button at the top (round 2c step pattern). */}
      {adding && (
        <Section title="העלאת קובץ חדש">
          {/*
            Not a FormCard: this one needs multipart encoding to carry the file
            itself, and the kit's form helper does not set it.
          */}
          <form
            action={startImport}
            encType="multipart/form-data"
            className="space-y-3 rounded-lg border border-line bg-white p-4"
          >
            <h2 className="text-sm font-semibold">קובץ הוצאות</h2>
            <p className="text-xs text-muted">
              הקובץ חייב לכלול עמודות של קטגוריה, תאריך וסכום. התאריך יכול להיות תאריך רגיל של אקסל,
              או בכתב 2026-09-24. תאריך עם לוכסנים (24/09/2026) יידחה, כדי שלא יתבלבלו יום וחודש.
            </p>

            <label className="block text-sm">
              <span className="mb-1 block">בחירת קובץ</span>
              <input
                type="file"
                name="file"
                accept={FILE_ACCEPT}
                required
                className="w-full rounded-md border border-sand bg-white px-3 py-2 text-sm"
              />
            </label>

            <SubmitButton label="העלאה" />
          </form>
          <CancelLink href="/expenses/imports" />
        </Section>
      )}

      <Section title="ייבואים קודמים">
        <DataTable
          columns={columns}
          rows={batches}
          rowKey={(batch) => batch.id}
          empty="לא בוצעו ייבואים עדיין."
        />
      </Section>
    </>
  );
}
