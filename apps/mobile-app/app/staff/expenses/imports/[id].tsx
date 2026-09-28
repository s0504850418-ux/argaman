import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import {
  confirmImportBatch,
  getImportBatch,
  parseImportBatch,
  previewImportBatch,
} from '@argaman/api-client';
import type { ImportBatch, ImportRowError } from '@argaman/api-client';
import {
  Badge,
  Button,
  Card,
  Chip,
  Note,
  Row,
  formatInstant,
  formatMoney,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { labelFor } from '@argaman/shared-types';
import type { ImportBatchStatus } from '@argaman/shared-types';

import { FormCard, Heading, Loaded, OwnerOnly } from '@/components/staff-ui';
import { orDash, useAction } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One import batch, one stage at a time, as the web's `/expenses/imports/[id]`.
 *
 * Doc 2 §12 requires a person between the stages, so no action here chains
 * two: parsing does not preview, previewing does not confirm, and each one
 * leaves its result on the batch for the next read. That is also why a row
 * count travels with the confirmation — agreeing to an import means agreeing
 * to one specific file, not to whatever is in storage by then.
 *
 * A file with one bad row imports nothing. The errors are listed by line so
 * the file can be fixed and sent again, which is the whole point of refusing
 * a partial import. The money in a preview or a confirmation is the API's
 * decimal string, shown and never parsed.
 */

/** The web's `IMPORT_STATUS_LABELS` (`apps/admin-web/src/lib/labels.ts`); shared-types has none. */
const IMPORT_STATUS_LABELS: Readonly<Record<ImportBatchStatus, string>> = {
  uploaded: 'הועלה',
  validated: 'עבר בדיקה',
  previewed: 'בתצוגה מקדימה',
  confirmed: 'אושר',
  imported: 'יובא',
  failed: 'נכשל',
};

/** Reads the error list off the batch without trusting its shape. */
function errorsOf(report: unknown): ImportRowError[] {
  if (typeof report !== 'object' || report === null) return [];
  const errors = (report as { errors?: unknown }).errors;
  return Array.isArray(errors) ? (errors as ImportRowError[]) : [];
}

export default function StaffImportBatchScreen() {
  return (
    <OwnerOnly>
      <ImportBatchScreen />
    </OwnerOnly>
  );
}

function ImportBatchScreen() {
  const { api } = useSession();
  const { id, uploaded } = useLocalSearchParams<{ id: string; uploaded?: string }>();

  const load = useCallback(() => getImportBatch(api, id), [api, id]);
  const state = useAsync(load, [api, id]);

  return (
    <Loaded state={state} notFound="קובץ הייבוא לא נמצא.">
      {(batch) => <BatchBody batch={batch} reload={state.reload} uploadFailed={uploaded === '0'} />}
    </Loaded>
  );
}

function BatchBody({
  batch,
  reload,
  uploadFailed,
}: {
  batch: ImportBatch;
  reload: () => void;
  /** Set by the upload on the list screen when the file did not reach storage (the web's `uploaded=0`). */
  uploadFailed: boolean;
}) {
  const { api } = useSession();
  const router = useRouter();
  const errors = errorsOf(batch.error_report);

  const parse = useAction();
  const preview = useAction();
  const confirm = useAction();
  const [confirmDuplicate, setConfirmDuplicate] = useState(false);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>{orDash(batch.original_file_name)}</Text>
      <Badge label={labelFor(IMPORT_STATUS_LABELS, batch.status)} />
      {uploadFailed ? (
        <Note>
          הקובץ לא נכתב לאחסון: שורת הייבוא נוצרה, אך העלאת הקובץ עצמו לא הושלמה. בלי הקובץ שלב
          הבדיקה ייכשל. נסו להעלות שוב.
        </Note>
      ) : null}

      <Card>
        <Row label="הועלה" value={formatInstant(batch.uploaded_at)} />
        <Row
          label="שורות שנקראו"
          value={batch.row_count === null ? 'טרם נבדק' : String(batch.row_count)}
        />
        <Row label="שגיאות" value={String(errors.length)} />
        <Row label="אושר" value={formatInstant(batch.confirmed_at)} />
        <Row label="יובא" value={formatInstant(batch.imported_at)} />
      </Card>

      <Heading
        title="שלבי הייבוא"
        description="כל שלב נפרד ומחייב החלטה של אדם. אין קיצור דרך משלב אחד לאחר."
      />

      <FormCard
        title="1 · בדיקת הקובץ"
        description="קריאת הקובץ ובדיקת כל שורה. גם אחרי שורה שגויה הבדיקה ממשיכה, כדי שתקבלו את כל הרשימה בבת אחת."
        action={parse}
        submitLabel="בדיקה"
        onSubmit={() => {
          parse.run(async () => {
            const result = await parseImportBatch(api, batch.id);
            reload();
            return result.error_count === 0
              ? 'הקובץ נקרא ונמצא תקין.'
              : `הקובץ נקרא ונמצאו בו ${String(result.error_count)} שגיאות. תקנו אותן והעלו קובץ מתוקן.`;
          });
        }}
      />

      <FormCard
        title="2 · תצוגה מקדימה"
        description="הקובץ נקרא שוב ומוצג הסכום הכולל שאתם עומדים לאשר."
        action={preview}
        submitLabel="תצוגה מקדימה"
        onSubmit={() => {
          preview.run(async () => {
            const result = await previewImportBatch(api, batch.id);
            reload();
            return `תצוגה מקדימה: ${String(result.row_count)} שורות, סך ${formatMoney(result.total_amount)}.`;
          });
        }}
      />

      <FormCard
        title="3 · אישור וייבוא"
        description="האישור תקף למספר השורות שראיתם. אם הקובץ השתנה מאז, הבקשה תידחה."
        action={confirm}
        submitLabel="אישור וייבוא"
        onSubmit={() => {
          confirm.run(async () => {
            // The count the person saw, as the web sends it: zero before a
            // parse, which the API refuses rather than importing unseen.
            const result = await confirmImportBatch(api, batch.id, {
              expected_row_count: batch.row_count ?? 0,
              // Only when the person chose to, after reading the warning (§40).
              confirm_duplicate: confirmDuplicate,
            });
            reload();
            return `הייבוא הושלם: ${String(result.rows_imported)} הוצאות נרשמו, סך ${formatMoney(result.total_amount)}.`;
          });
        }}
      >
        <Text style={styles.hint}>
          {batch.row_count === null
            ? 'יש לבדוק את הקובץ תחילה.'
            : `אישור ייבוא של ${String(batch.row_count)} שורות.`}
        </Text>
        {(batch.duplicate_warning ?? null) === null ? null : (
          <>
            <Note>
              {batch.duplicate_warning} אם תמשיכו, ההוצאות ייכתבו פעם נוספת, וההחלטה נרשמת.
            </Note>
            <Chip
              label="קראתי, ואני מייבא את הקובץ הזה שוב"
              active={confirmDuplicate}
              onPress={() => setConfirmDuplicate((value) => !value)}
            />
          </>
        )}
      </FormCard>

      <Heading
        title="שגיאות בקובץ"
        description="קובץ עם שורה שגויה אחת אינו מיובא חלקית. תקנו והעלו מחדש."
      />
      {errors.length === 0 ? (
        <Text style={styles.hint}>לא נמצאו שגיאות בקובץ.</Text>
      ) : (
        errors.map((row) => (
          <Card key={`${String(row.row)}-${row.column}-${row.code}`}>
            <Row label="שורה" value={String(row.row)} />
            <Row label="עמודה" value={row.column} />
            <Row label="מה לא תקין" value={row.message} />
          </Card>
        ))
      )}

      <Button
        label="חזרה לייבואים"
        tone="secondary"
        onPress={() => router.push('/staff/expenses/imports')}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
