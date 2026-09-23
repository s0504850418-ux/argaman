import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { listImportBatches } from '@argaman/api-client';
import { Badge, Button, Card, Note, Row, formatInstant, useSession } from '@argaman/mobile-core';
import { labelFor } from '@argaman/shared-types';
import type { ImportBatchStatus } from '@argaman/shared-types';

import { Heading, OwnerOnly, PagedList } from '@/components/staff-ui';
import { PAGE_LIMIT, orDash, usePagedList } from '@/lib/staff';

/**
 * Importing expenses from a spreadsheet, as the web's `/expenses/imports`.
 *
 * Doc 2 §12 makes this a sequence with a person in the middle: upload, parse,
 * validate, preview, errors, confirm, import. The web's screen is the first
 * step and the list of everything that has been through it. The phone has the
 * list and every step after the upload: the app carries no file picker
 * (`expo-document-picker` is not a dependency, and one is not added for a
 * single screen), so the workbook itself is placed from the web, and the batch
 * it makes is then worked here or there — the same endpoints either way
 * (DECISIONS.md section 18).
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

  const state = usePagedList(
    (cursor) => listImportBatches(api, { cursor, limit: PAGE_LIMIT }),
    [api],
  );

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>
        העלאה, בדיקה, תצוגה מקדימה, אישור, ייבוא. כל שלב נפרד, ובאמצע יושב אדם.
      </Text>

      <Heading title="העלאת קובץ חדש" />
      <Note>
        הקובץ עצמו מועלה בממשק הניהול במחשב, במסך ייבוא הוצאות (/expenses/imports): לאפליקציה אין
        בורר קבצים. מרגע שהקובץ נקלט, הבדיקה, התצוגה המקדימה והאישור נעשים גם כאן.
      </Note>
      <Note>
        הקובץ חייב לכלול עמודות של קטגוריה, תאריך וסכום. תאריך נקרא בתבנית ISO (YYYY-MM-DD) או
        כתאריך של אקסל; תאריך עם לוכסנים נדחה כדי שלא ייקרא הפוך.
      </Note>

      <Heading title="ייבואים קודמים" />
      <PagedList state={state} empty="לא בוצעו ייבואים עדיין." notLoaded="הייבואים לא נטענו.">
        {(batches) =>
          batches.map((batch) => (
            <Card key={batch.id} onPress={() => router.push(`/staff/expenses/imports/${batch.id}`)}>
              <Text style={styles.title}>{orDash(batch.original_file_name)}</Text>
              <Row label="שורות" value={batch.row_count === null ? '—' : String(batch.row_count)} />
              <Row label="הועלה" value={formatInstant(batch.uploaded_at)} />
              <Row label="אושר" value={formatInstant(batch.confirmed_at)} />
              <Row label="יובא" value={formatInstant(batch.imported_at)} />
              <Badge label={labelFor(IMPORT_STATUS_LABELS, batch.status)} />
            </Card>
          ))
        }
      </PagedList>

      <Button
        label="חזרה להוצאות"
        tone="secondary"
        onPress={() => router.push('/staff/expenses')}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: '#faf9fb', paddingBottom: 32 },
  title: { fontSize: 16, fontWeight: '600', textAlign: 'right' },
  hint: { fontSize: 13, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
