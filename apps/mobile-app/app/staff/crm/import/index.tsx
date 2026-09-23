import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { listLeadImports } from '@argaman/api-client';
import { Badge, Button, Card, Note, Row, formatInstant, useSession } from '@argaman/mobile-core';

import { Heading, OwnerOnly, PagedList } from '@/components/staff-ui';
import { PAGE_LIMIT, orDash, usePagedList } from '@/lib/staff';

import { IMPORT_STATUS_LABELS } from '@/lib/crm-labels';

/**
 * Importing leads from the temporary CRM — the web's `/crm/import` on the
 * owner's phone (DECISIONS.md sections 18 and 20;
 * `docs/TEMP_CRM_IMPORT_CONTRACT.md`).
 *
 * The web reads two CSV files in the browser and sends them to the API as
 * text; the API keeps them on the run so the confirmation imports exactly
 * what was previewed. The phone has no file picker, so the one step it does
 * not mirror is choosing the files: that is said in words, and everything
 * after it — the runs, what each would do, the confirmation — is here. The
 * web opens this to management alone, and so does the phone.
 */
export default function LeadImportsScreen() {
  return (
    <OwnerOnly>
      <ImportRuns />
    </OwnerOnly>
  );
}

function ImportRuns() {
  const { api } = useSession();
  const router = useRouter();
  const runs = usePagedList((cursor) => listLeadImports(api, { cursor, limit: PAGE_LIMIT }), [api]);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>
        שני קבצי CSV, תצוגה מקדימה, ואישור. שום ליד אינו נכתב לפני שאדם ראה מה ייכתב.
      </Text>

      <Heading title="תצוגה מקדימה של ייבוא חדש" />
      <Note>
        הקבצים מהייצוא מועלים מהמחשב, במסך הייבוא בממשק הניהול (‎/crm/import). לאפליקציה אין בורר
        קבצים. אחרי ההעלאה הריצה מופיעה כאן, ואפשר לקרוא אותה ולאשר אותה מהטלפון.
      </Note>
      <Note>
        העמודות, הערכים והתאריכים מוגדרים ב־docs/TEMP_CRM_IMPORT_CONTRACT.md, ותבניות לדוגמה נמצאות
        ב־docs/templates/temp-crm. עמודה שאינה בחוזה, מקור או שלב שאינם ברשימה, ותאריך ללא אזור זמן
        — כולם נדחים עם מספר השורה, ולא מנוחשים.
      </Note>

      <Heading title="ריצות קודמות" />
      <PagedList state={runs} empty="לא הורצו ייבואים עדיין." notLoaded="הריצות לא נטענו.">
        {(items) =>
          items.map((run) => (
            <Card key={run.id} onPress={() => router.push(`/staff/crm/import/${run.id}`)}>
              <Text style={styles.title}>{orDash(run.leads_file_name)}</Text>
              <Row label="קובץ הפעילויות" value={orDash(run.activities_file_name)} />
              <Row
                label="לידים"
                value={`${String(run.summary.leads.would_create)} חדשים · ${String(run.summary.leads.would_update)} עדכונים · ${String(run.summary.leads.would_skip)} ללא שינוי · ${String(run.summary.leads.invalid)} שגויים`}
              />
              <Row label="הורץ" value={formatInstant(run.created_at)} />
              <Row label="יובא" value={formatInstant(run.imported_at)} />
              <Badge label={IMPORT_STATUS_LABELS[run.status]} />
            </Card>
          ))
        }
      </PagedList>

      <Button label="חזרה ללידים" tone="secondary" onPress={() => router.push('/staff/crm')} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: '#faf9fb', paddingBottom: 32 },
  title: { fontSize: 16, fontWeight: '600', textAlign: 'right' },
  hint: { fontSize: 13, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
