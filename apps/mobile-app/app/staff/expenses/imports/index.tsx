import { useState } from 'react';
import { useRouter } from 'expo-router';
import { File } from 'expo-file-system';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { listImportBatches, startExpenseImport } from '@argaman/api-client';
import {
  BottomSheet,
  Button,
  ErrorPanel,
  ListRow,
  Note,
  Row,
  formatInstant,
  useSession,
} from '@argaman/mobile-core';
import { EXPENSE_IMPORTS_BUCKET, hebrewCount, labelFor } from '@argaman/shared-types';
import type { ImportBatchStatus } from '@argaman/shared-types';

import { OwnerOnly, PagedList } from '@/components/staff-ui';
import {
  WORKBOOK_PICKER_TYPES,
  documentSize,
  pickDocument,
  withinUploadLimit,
  workbookMimeType,
} from '@/lib/documents';
import type { PickedDocument } from '@/lib/documents';
import { PAGE_LIMIT, orDash, useAction, usePagedList } from '@/lib/staff';

import { fieldProfile, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * Importing expenses from a spreadsheet, as the web's `/expenses/imports` —
 * in the round-2c language: the upload opens from the top action into one
 * sheet, and every batch is a compact row opening its own screen.
 *
 * Doc 2 §12 makes this a sequence with a person in the middle: upload,
 * parse, validate, preview, errors, confirm, import. The workbook is chosen
 * with the system's file picker and written to storage through the one-use
 * signed link the API issues, exactly as the web writes it.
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

export default function StaffImportsScreen() {
  return (
    <OwnerOnly>
      <ImportBatches />
    </OwnerOnly>
  );
}

function ImportBatches() {
  const { api } = useSession();
  const router = useRouter();
  const [uploading, setUploading] = useState(false);

  const state = usePagedList(
    (cursor) => listImportBatches(api, { cursor, limit: PAGE_LIMIT }),
    [api],
  );

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>
        העלאה, בדיקה, תצוגה מקדימה, אישור, ייבוא. כל שלב נפרד, ובאמצע יושב אדם.
      </Text>

      <Button label="העלאת קובץ חדש" onPress={() => setUploading(true)} />
      {uploading ? <NewBatchSheet onClose={() => setUploading(false)} /> : null}

      <PagedList state={state} empty="לא בוצעו ייבואים עדיין." notLoaded="הייבואים לא נטענו.">
        {(batches) =>
          batches.map((batch) => (
            <ListRow
              key={batch.id}
              title={orDash(batch.original_file_name)}
              badge={labelFor(IMPORT_STATUS_LABELS, batch.status)}
              line2={`הועלה ${formatInstant(batch.uploaded_at)}${batch.row_count === null ? '' : ` · ${hebrewCount(batch.row_count, 'שורה אחת', 'שורות')}`}`}
              onPress={() => router.push(`/staff/expenses/imports/${batch.id}`)}
            />
          ))
        }
      </PagedList>
    </ScrollView>
  );
}

/**
 * Choosing the workbook and placing it in storage, from the sheet. The API
 * issues the path and a one-use token; the phone never holds a storage
 * credential. A batch whose file did not reach storage says so on the next
 * screen rather than pretending it was uploaded.
 */
function NewBatchSheet({ onClose }: { onClose: () => void }) {
  const { api, supabase } = useSession();
  const router = useRouter();
  const action = useAction();
  const [workbook, setWorkbook] = useState<PickedDocument | null>(null);

  const choose = () => {
    pickDocument(WORKBOOK_PICKER_TYPES)
      .then((document) => {
        if (document !== null) setWorkbook(document);
      })
      .catch(() => {
        // The picker could not open; nothing was chosen.
      });
  };

  const tooLarge = workbook !== null && !withinUploadLimit(workbook);

  const submit = () => {
    if (workbook === null || tooLarge) return;
    action.run(async () => {
      const contentType = workbookMimeType(workbook);
      const started = await startExpenseImport(api, {
        file_name: workbook.name,
        declared_mime_type: contentType,
        file_size_bytes: documentSize(workbook),
      });

      let uploaded = false;
      if (started.upload_url !== null && started.upload_token !== null) {
        // `File` implements Blob, so the bytes stream from disk.
        const { error } = await supabase.storage
          .from(EXPENSE_IMPORTS_BUCKET)
          .uploadToSignedUrl(started.upload_path, started.upload_token, new File(workbook.uri), {
            contentType,
          });
        uploaded = error === null;
      }

      setWorkbook(null);
      onClose();
      router.push(`/staff/expenses/imports/${started.batch_id}?uploaded=${uploaded ? '1' : '0'}`);
    }, 'הקובץ נקלט.');
  };

  return (
    <BottomSheet
      visible
      title="העלאת קובץ חדש"
      explanation="אקסל (xlsx) או CSV, עד 15MB. אחרי ההעלאה — בדיקה, תצוגה מקדימה ואישור, כל אחד בנפרד."
      submitLabel="העלאה"
      cancelLabel="חזרה לייבואים"
      busy={action.busy}
      submitDisabled={workbook === null || tooLarge}
      onSubmit={submit}
      onClose={onClose}
    >
      <Row label="קובץ" value={workbook?.name ?? 'לא נבחר'} />
      {tooLarge ? <Note>הקובץ גדול מ־15MB ואינו יכול לעלות.</Note> : null}
      <Button
        label={workbook === null ? 'בחירת קובץ' : 'החלפת הקובץ'}
        tone="secondary"
        onPress={choose}
        disabled={action.busy}
      />
      <Note>
        הקובץ חייב לכלול עמודות של קטגוריה, תאריך וסכום. התאריך יכול להיות תאריך רגיל של אקסל, או
        בכתב 2026-09-24. תאריך עם לוכסנים (24/09/2026) יידחה, כדי שלא יתבלבלו יום וחודש.
      </Note>
      {action.error === null ? null : (
        <ErrorPanel message={action.error} reference={action.reference} />
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
