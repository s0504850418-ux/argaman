import { useCallback, useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import {
  confirmImportBatch,
  getImportBatch,
  parseImportBatch,
  previewImportBatch,
} from '@argaman/api-client';
import type { ImportBatch, ImportRowError } from '@argaman/api-client';
import {
  ActionRow,
  Badge,
  BottomSheet,
  ErrorPanel,
  FactsCard,
  ListRow,
  Note,
  Row,
  formatInstant,
  formatMoney,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { hebrewCount, labelFor } from '@argaman/shared-types';
import type { ImportBatchStatus } from '@argaman/shared-types';

import { Heading, Loaded, OwnerOnly } from '@/components/staff-ui';
import { ToggleRow } from '@/components/toggle-row';
import { orDash, useAction } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One import batch as a guided sequence (round 2c): the stage whose turn it
 * is opens from a row into a sheet; the stages already passed read as done
 * rows; the ones ahead wait. Doc 2 §12 still holds — no action chains two
 * stages, and a person decides between them. The row count travels with the
 * confirmation, so agreeing to an import means agreeing to one specific
 * file. A file with one bad row imports nothing.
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

/** How many stages the batch has already passed, by the server's status. */
function stagesDone(status: string): number {
  if (status === 'validated') return 1;
  if (status === 'previewed') return 2;
  if (status === 'confirmed' || status === 'imported') return 3;
  // uploaded, failed, or anything unknown: the check is still the next move.
  return 0;
}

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

type Sheet = 'parse' | 'preview' | 'confirm' | null;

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
  const errors = errorsOf(batch.error_report);
  const done = stagesDone(batch.status);

  const parse = useAction();
  const preview = useAction();
  const confirm = useAction();
  const [sheet, setSheet] = useState<Sheet>(null);
  const [confirmDuplicate, setConfirmDuplicate] = useState(false);

  const runParse = () => {
    parse.run(async () => {
      const result = await parseImportBatch(api, batch.id);
      setSheet(null);
      reload();
      return result.error_count === 0
        ? 'הקובץ נקרא ונמצא תקין.'
        : `הקובץ נקרא ונמצאו בו ${String(result.error_count)} שגיאות. תקנו אותן והעלו קובץ מתוקן.`;
    });
  };

  const runPreview = () => {
    preview.run(async () => {
      const result = await previewImportBatch(api, batch.id);
      setSheet(null);
      reload();
      return `תצוגה מקדימה: ${String(result.row_count)} שורות, סך ${formatMoney(result.total_amount)}.`;
    });
  };

  const runConfirm = () => {
    confirm.run(async () => {
      // The count the person saw, as the web sends it: zero before a
      // parse, which the API refuses rather than importing unseen.
      const result = await confirmImportBatch(api, batch.id, {
        expected_row_count: batch.row_count ?? 0,
        // Only when the person chose to, after reading the warning (§40).
        confirm_duplicate: confirmDuplicate,
      });
      setSheet(null);
      reload();
      return `הייבוא הושלם: ${String(result.rows_imported)} הוצאות נרשמו, סך ${formatMoney(result.total_amount)}.`;
    });
  };

  const doneMessage = confirm.done ?? preview.done ?? parse.done;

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

      <FactsCard>
        <Row label="הועלה" value={formatInstant(batch.uploaded_at)} />
        <Row
          label="שורות שנקראו"
          value={batch.row_count === null ? 'טרם נבדק' : String(batch.row_count)}
        />
        <Row label="שגיאות" value={String(errors.length)} />
        <Row label="אושר" value={formatInstant(batch.confirmed_at)} />
        <Row label="יובא" value={formatInstant(batch.imported_at)} />
      </FactsCard>

      <Heading
        title="שלבי הייבוא"
        description="כל שלב נפרד ומחייב החלטה של אדם. אין קיצור דרך משלב אחד לאחר."
      />
      {doneMessage === null ? null : <Text style={styles.done}>{doneMessage}</Text>}
      {batch.status === 'failed' ? (
        <Note>הבדיקה מצאה שגיאות. תקנו את הקובץ, העלו אותו מחדש ובדקו שוב.</Note>
      ) : null}

      {/* 1 · the check. */}
      {done >= 1 ? (
        <ListRow
          title="1 · בדיקת הקובץ"
          badge="בוצע"
          badgeTone="done"
          line2={
            batch.row_count === null
              ? 'הקובץ נקרא.'
              : `נקראו ${hebrewCount(batch.row_count, 'שורה אחת', 'שורות')}, ${hebrewCount(errors.length, 'שגיאה אחת', 'שגיאות')}`
          }
        />
      ) : (
        <ActionRow
          title="1 · בדיקת הקובץ"
          explanation="קריאת הקובץ ובדיקת כל שורה; גם אחרי שורה שגויה הבדיקה ממשיכה"
          onPress={() => setSheet('parse')}
        />
      )}

      {/* 2 · the preview. */}
      {done >= 2 ? (
        <ListRow title="2 · תצוגה מקדימה" badge="בוצע" badgeTone="done" line2="הסכום הכולל הוצג." />
      ) : done === 1 ? (
        <ActionRow
          title="2 · תצוגה מקדימה"
          explanation="הקובץ נקרא שוב ומוצג הסכום הכולל שאתם עומדים לאשר"
          onPress={() => setSheet('preview')}
        />
      ) : (
        <ListRow title="2 · תצוגה מקדימה" badge="ממתין" line2="אחרי בדיקת הקובץ." />
      )}

      {/* 3 · the confirmation. */}
      {done >= 3 ? (
        <ListRow
          title="3 · אישור וייבוא"
          badge="בוצע"
          badgeTone="done"
          line2={`אושר ${formatInstant(batch.confirmed_at)} · יובא ${formatInstant(batch.imported_at)}`}
        />
      ) : done === 2 ? (
        <ActionRow
          title="3 · אישור וייבוא"
          explanation="האישור תקף למספר השורות שראיתם; קובץ שהשתנה מאז יידחה"
          onPress={() => setSheet('confirm')}
        />
      ) : (
        <ListRow title="3 · אישור וייבוא" badge="ממתין" line2="אחרי התצוגה המקדימה." />
      )}

      <Heading
        title="שגיאות בקובץ"
        description="קובץ עם שורה שגויה אחת אינו מיובא חלקית. תקנו והעלו מחדש."
      />
      {errors.length === 0 ? (
        <Text style={styles.hint}>לא נמצאו שגיאות בקובץ.</Text>
      ) : (
        errors.map((row) => (
          <ListRow
            key={`${String(row.row)}-${row.column}-${row.code}`}
            title={`שורה ${String(row.row)} · ${row.column}`}
            line2={row.message}
          />
        ))
      )}

      <BottomSheet
        visible={sheet === 'parse'}
        title="בדיקת הקובץ"
        explanation="קריאת הקובץ ובדיקת כל שורה. גם אחרי שורה שגויה הבדיקה ממשיכה, כדי שתקבלו את כל הרשימה בבת אחת."
        submitLabel="בדיקה"
        cancelLabel="חזרה לקובץ"
        busy={parse.busy}
        onSubmit={runParse}
        onClose={() => setSheet(null)}
      >
        {parse.error === null ? null : (
          <ErrorPanel message={parse.error} reference={parse.reference} />
        )}
      </BottomSheet>

      <BottomSheet
        visible={sheet === 'preview'}
        title="תצוגה מקדימה"
        explanation="הקובץ נקרא שוב ומוצג הסכום הכולל שאתם עומדים לאשר."
        submitLabel="תצוגה מקדימה"
        cancelLabel="חזרה לקובץ"
        busy={preview.busy}
        onSubmit={runPreview}
        onClose={() => setSheet(null)}
      >
        {preview.error === null ? null : (
          <ErrorPanel message={preview.error} reference={preview.reference} />
        )}
      </BottomSheet>

      <BottomSheet
        visible={sheet === 'confirm'}
        title="אישור וייבוא"
        explanation="האישור תקף למספר השורות שראיתם. אם הקובץ השתנה מאז, הבקשה תידחה."
        submitLabel="אישור וייבוא"
        cancelLabel="חזרה לקובץ"
        busy={confirm.busy}
        submitDisabled={(batch.duplicate_warning ?? null) !== null && !confirmDuplicate}
        onSubmit={runConfirm}
        onClose={() => setSheet(null)}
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
            <ToggleRow
              label="קראתי, ואני מייבא את הקובץ הזה שוב"
              value={confirmDuplicate}
              onChange={setConfirmDuplicate}
              disabled={confirm.busy}
            />
          </>
        )}
        {confirm.error === null ? null : (
          <ErrorPanel message={confirm.error} reference={confirm.reference} />
        )}
      </BottomSheet>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  done: {
    fontSize: T.body,
    fontFamily: nativeFonts.body.semibold,
    color: palette.successText,
    textAlign: 'right',
  },
});
