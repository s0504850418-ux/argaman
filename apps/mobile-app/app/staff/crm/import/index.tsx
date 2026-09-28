import { useState } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { listLeadImports, previewLeadImport } from '@argaman/api-client';
import { Badge, Button, Card, Note, Row, formatInstant, useSession } from '@argaman/mobile-core';

import { FormCard, Heading, OwnerOnly, PagedList } from '@/components/staff-ui';
import { CSV_PICKER_TYPES, pickDocument, readDocumentText } from '@/lib/documents';
import type { PickedDocument } from '@/lib/documents';
import { PAGE_LIMIT, orDash, useAction, usePagedList } from '@/lib/staff';

import { IMPORT_STATUS_LABELS } from '@/lib/crm-labels';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * Importing leads from the temporary CRM — the web's `/crm/import` on the
 * owner's phone (DECISIONS.md sections 18 and 20;
 * `docs/TEMP_CRM_IMPORT_CONTRACT.md`).
 *
 * The web reads two CSV files in the browser and sends them to the API as
 * text; the API keeps them on the run so the confirmation imports exactly
 * what was previewed. The phone does the same since 2026-09-24 (owner
 * instruction 9): the two files are chosen with the system's file picker, read
 * as text on the phone, and sent exactly as the web sends them. Everything
 * after — the runs, what each would do, the confirmation — was already here.
 * The web opens this to management alone, and so does the phone.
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
      <NewRun />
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

/**
 * Choosing the two files and asking for the dry run. Nothing is written but
 * the run itself; the next screen shows what the import would do.
 */
function NewRun() {
  const { api } = useSession();
  const router = useRouter();
  const action = useAction();
  const [leads, setLeads] = useState<PickedDocument | null>(null);
  const [activities, setActivities] = useState<PickedDocument | null>(null);

  const choose = (set: (document: PickedDocument | null) => void) => {
    pickDocument(CSV_PICKER_TYPES)
      .then((document) => {
        if (document !== null) set(document);
      })
      .catch(() => {
        // The picker could not open; nothing was chosen, and the button stays.
      });
  };

  const submit = () => {
    if (leads === null) return;
    action.run(async () => {
      const run = await previewLeadImport(api, {
        external_source: 'airtable',
        leads_file_name: leads.name,
        activities_file_name: activities?.name ?? null,
        leads_csv: await readDocumentText(leads),
        activities_csv: activities === null ? null : await readDocumentText(activities),
      });
      setLeads(null);
      setActivities(null);
      router.push(`/staff/crm/import/${run.id}`);
    }, 'התצוגה המקדימה מוכנה.');
  };

  return (
    <FormCard
      title="בחירת קבצים"
      description="קובץ הלידים חובה; קובץ הפעילויות לא חובה. שום ליד אינו נכתב בשלב הזה."
      action={action}
      submitLabel="תצוגה מקדימה"
      onSubmit={submit}
      disabled={leads === null}
    >
      <Row label="לידים (leads.csv)" value={leads?.name ?? 'לא נבחר'} />
      <Button
        label={leads === null ? 'בחירת קובץ לידים' : 'החלפת קובץ הלידים'}
        tone="secondary"
        onPress={() => choose(setLeads)}
        disabled={action.busy}
      />
      <Row label="פעילויות (activities.csv)" value={activities?.name ?? 'לא נבחר'} />
      <Button
        label={activities === null ? 'בחירת קובץ פעילויות' : 'החלפת קובץ הפעילויות'}
        tone="secondary"
        onPress={() => choose(setActivities)}
        disabled={action.busy}
      />
      {activities === null ? null : (
        <Button
          label="בלי קובץ פעילויות"
          tone="secondary"
          onPress={() => setActivities(null)}
          disabled={action.busy}
        />
      )}
    </FormCard>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
