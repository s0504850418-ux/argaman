import { useState } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { listLeadImports, previewLeadImport } from '@argaman/api-client';
import {
  ActionRow,
  BottomSheet,
  Button,
  ErrorPanel,
  ListRow,
  Note,
  Row,
  formatInstant,
  useSession,
} from '@argaman/mobile-core';

import { Heading, OwnerOnly, PagedList } from '@/components/staff-ui';
import { CSV_PICKER_TYPES, pickDocument, readDocumentText } from '@/lib/documents';
import type { PickedDocument } from '@/lib/documents';
import { PAGE_LIMIT, orDash, useAction, usePagedList } from '@/lib/staff';

import { IMPORT_STATUS_LABELS } from '@/lib/crm-labels';

import { fieldProfile, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * Importing leads from the temporary CRM — the web's `/crm/import` on the
 * owner's phone (DECISIONS.md sections 18 and 20).
 *
 * The web reads two CSV files in the browser and sends them to the API as
 * text; the API keeps them on the run so the confirmation imports exactly
 * what was previewed. The phone does the same: the two files are chosen with
 * the system's file picker in a sheet the "ייבוא חדש" row opens, read as
 * text on the phone, and sent exactly as the web sends them. The web opens
 * this to management alone, and so does the phone.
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

      <NewRun />
      <Note>
        עמודה שאינה בתבנית המוסכמת, מקור או שלב שאינם ברשימה, ותאריך ללא אזור זמן — נדחים עם מספר
        השורה, ולא מנוחשים.
      </Note>

      <Heading title="ריצות קודמות" />
      <PagedList state={runs} empty="לא הורצו ייבואים עדיין." notLoaded="הריצות לא נטענו.">
        {(items) =>
          items.map((run) => (
            <ListRow
              key={run.id}
              title={orDash(run.leads_file_name)}
              badge={IMPORT_STATUS_LABELS[run.status]}
              line2={`${String(run.summary.leads.would_create)} חדשים · ${String(run.summary.leads.would_update)} עדכונים · ${String(run.summary.leads.would_skip)} ללא שינוי · ${String(run.summary.leads.invalid)} שגויים`}
              line3={`הורץ ${formatInstant(run.created_at)} · יובא ${formatInstant(run.imported_at)}`}
              onPress={() => router.push(`/staff/crm/import/${run.id}`)}
            />
          ))
        }
      </PagedList>

      <Button label="חזרה ללידים" tone="secondary" onPress={() => router.push('/staff/crm')} />
    </ScrollView>
  );
}

/**
 * Choosing the two files and asking for the dry run, in a sheet. Nothing is
 * written but the run itself; the next screen shows what the import would do.
 */
function NewRun() {
  const { api } = useSession();
  const router = useRouter();
  const action = useAction();
  const [open, setOpen] = useState(false);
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
      setOpen(false);
      router.push(`/staff/crm/import/${run.id}`);
    }, 'התצוגה המקדימה מוכנה.');
  };

  return (
    <>
      <ActionRow
        title="ייבוא חדש"
        explanation="קובץ הלידים חובה; קובץ הפעילויות לא חובה · שום ליד אינו נכתב בשלב הזה"
        onPress={() => {
          action.clear();
          setOpen(true);
        }}
      />
      <BottomSheet
        visible={open}
        title="תצוגה מקדימה של ייבוא חדש"
        explanation="הקבצים נקראים בטלפון ונשלחים לבדיקה; שום ליד אינו נכתב בשלב הזה."
        submitLabel="תצוגה מקדימה"
        cancelLabel="חזרה לרשימה"
        busy={action.busy}
        submitDisabled={leads === null}
        onSubmit={submit}
        onClose={() => setOpen(false)}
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
        {action.error === null ? null : (
          <ErrorPanel message={action.error} reference={action.reference} />
        )}
      </BottomSheet>
    </>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
