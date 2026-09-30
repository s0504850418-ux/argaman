import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { confirmLeadImport, getLeadImport } from '@argaman/api-client';
import type { LeadImportRowResult, LeadImportRunDetail } from '@argaman/api-client';
import {
  ActionRow,
  Badge,
  BottomSheet,
  Button,
  Card,
  Chip,
  ErrorPanel,
  ListRow,
  Note,
  Row,
  formatInstant,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { IMPORT_SOURCE_LABELS, labelFor } from '@argaman/shared-types';

import { Heading, Loaded, OwnerOnly, Tile, TileRow } from '@/components/staff-ui';
import { orDash, useAction } from '@/lib/staff';

import { IMPORT_STATUS_LABELS } from '@/lib/crm-labels';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One import run: what it would do, or what it did — the web's
 * `/crm/import/[id]` on the owner's phone (DECISIONS.md sections 18 and 20).
 *
 * The errors come first, by row, because they are what the person fixes in
 * the export before running the preview again. The unmapped owners come
 * before the errors, because they are usually the whole list. The
 * confirmation appears only on a clean preview, and it carries the row count
 * the person saw, so the API can refuse to import a file that changed.
 */

/** The web page's own words for a planned row's action and its file, copied from it. */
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

/** How many planned rows are listed, as on the web; the counts above cover the rest. */
const MAX_LISTED = 300;

export default function LeadImportRunScreen() {
  return (
    <OwnerOnly>
      <RunLoader />
    </OwnerOnly>
  );
}

function RunLoader() {
  const { api } = useSession();
  const { id } = useLocalSearchParams<{ id: string }>();
  const load = useCallback(() => getLeadImport(api, id), [api, id]);
  const state = useAsync(load, [api, id]);

  return (
    <Loaded state={state} notFound="ריצת הייבוא לא נמצאה.">
      {(run) => <RunBody run={run} reload={state.reload} />}
    </Loaded>
  );
}

/** The web's `BlockedNotice`: a title and the reason the run stops here. */
function Blocked({ title, detail }: { title: string; detail: string }) {
  return (
    <Card>
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.hint}>{detail}</Text>
    </Card>
  );
}

function RunBody({ run, reload }: { run: LeadImportRunDetail; reload: () => void }) {
  const { api } = useSession();
  const router = useRouter();
  const confirm = useAction();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmDuplicate, setConfirmDuplicate] = useState(false);
  const { summary } = run;
  const errors = run.results.filter((row) => row.action === 'error');
  const planned = run.results.filter((row) => row.action !== 'error');

  const submit = () => {
    confirm.run(async () => {
      // The row count the person saw, so a file that changed since the
      // preview is refused rather than imported.
      await confirmLeadImport(api, run.id, {
        expected_lead_rows: summary.leads.total,
        // Only when the person chose to, after reading the warning (§40).
        confirm_duplicate: confirmDuplicate,
      });
      setConfirmOpen(false);
      reload();
    }, 'הייבוא בוצע.');
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>
        {run.status === 'imported' ? 'ייבוא שבוצע' : 'תצוגה מקדימה של ייבוא'}
      </Text>
      <Badge label={IMPORT_STATUS_LABELS[run.status]} />

      <Card>
        <Row label="קובץ הלידים" value={orDash(run.leads_file_name)} />
        <Row label="קובץ הפעילויות" value={orDash(run.activities_file_name)} />
        <Row label="מקור" value={labelFor(IMPORT_SOURCE_LABELS, run.external_source)} />
        <Row label="הורץ" value={formatInstant(run.created_at)} />
        <Row label="יובא" value={formatInstant(run.imported_at)} />
      </Card>

      <Heading title="לידים" />
      <TileRow>
        <Tile label="שורות" value={String(summary.leads.total)} />
        <Tile label="תקינות" value={String(summary.leads.valid)} />
        <Tile label="שגויות" value={String(summary.leads.invalid)} />
        <Tile label="ייווצרו" value={String(summary.leads.would_create)} />
        <Tile label="יעודכנו" value={String(summary.leads.would_update)} />
        <Tile label="ללא שינוי" value={String(summary.leads.would_skip)} />
      </TileRow>

      <Heading title="פעילויות" />
      <TileRow>
        <Tile label="שורות" value={String(summary.activities.total)} />
        <Tile label="תקינות" value={String(summary.activities.valid)} />
        <Tile label="שגויות" value={String(summary.activities.invalid)} />
        <Tile label="ייווצרו" value={String(summary.activities.would_create)} />
        <Tile label="כבר קיימות" value={String(summary.activities.would_skip)} />
      </TileRow>

      {summary.unmapped_owners.length === 0 ? null : (
        <>
          <Heading title="אחראים שלא נמצאו" />
          <Blocked
            title="כתובות דוא״ל שאינן שייכות לעובד פעיל אחד במערכת"
            detail={`${summary.unmapped_owners.join(' · ')} — תקנו את הכתובת בייצוא או ברשומת העובד. שום ליד אינו משויך בניחוש.`}
          />
        </>
      )}

      {errors.length === 0 ? null : (
        <>
          <Heading
            title="שורות שנדחו"
            description="הקובץ מיובא במלואו או בכלל לא. תקנו את השורות האלה בייצוא והריצו תצוגה מקדימה מחדש."
          />
          {errors.map((row) => (
            <ErrorRow key={`${row.file}-${String(row.row)}`} row={row} />
          ))}
        </>
      )}

      <Heading title="אישור" />
      {confirm.done === null ? null : <Note>{confirm.done}</Note>}
      {run.status === 'previewed' && summary.can_import ? (
        <>
          <ActionRow
            title="ייבוא הקבצים שנבדקו"
            explanation="הקבצים נבדקים שוב בתוך העסקה; אם משהו השתנה — לא נכתב דבר"
            onPress={() => {
              confirm.clear();
              setConfirmOpen(true);
            }}
          />
          <BottomSheet
            visible={confirmOpen}
            title="ייבוא הקבצים שנבדקו"
            explanation={`ייווצרו ${String(summary.leads.would_create)} לידים, יעודכנו ${String(summary.leads.would_update)}, ו־${String(summary.leads.would_skip)} יישארו כפי שהם; ${String(summary.activities.would_create)} פעילויות יתווספו.`}
            submitLabel="ייבוא"
            cancelLabel="חזרה לתצוגה"
            busy={confirm.busy}
            submitDisabled={(run.duplicate_warning ?? null) !== null && !confirmDuplicate}
            onSubmit={submit}
            onClose={() => setConfirmOpen(false)}
          >
            {(run.duplicate_warning ?? null) === null ? null : (
              <>
                <Note>
                  {run.duplicate_warning} אפשר להמשיך — לידים שכבר יובאו לא ייווצרו שוב — אבל ההחלטה
                  נרשמת.
                </Note>
                <Chip
                  label="קראתי, ואני מייבא את הקבצים האלה שוב"
                  active={confirmDuplicate}
                  onPress={() => setConfirmDuplicate((value) => !value)}
                />
              </>
            )}
            {confirm.error === null ? null : (
              <ErrorPanel message={confirm.error} reference={confirm.reference} />
            )}
          </BottomSheet>
        </>
      ) : run.status === 'imported' ? (
        <Card>
          <Text style={styles.body}>
            הייבוא בוצע. לייבוא נוסף — ייצוא חדש ותצוגה מקדימה חדשה; שורות שכבר יובאו יזוהו לפי
            המזהה החיצוני ולא ייווצרו שוב.
          </Text>
        </Card>
      ) : (
        <Blocked
          title="הריצה הזו אינה ניתנת לאישור."
          detail="קובץ עם שורה שגויה אחת אינו מיובא כלל. תקנו את הייצוא והעלו אותו מחדש לתצוגה מקדימה."
        />
      )}

      <Heading
        title="מה יקרה לכל שורה"
        {...(planned.length > MAX_LISTED
          ? {
              description: `מוצגות ${String(MAX_LISTED)} השורות הראשונות מתוך ${String(planned.length)}.`,
            }
          : {})}
      />
      {planned.length === 0 ? (
        <Text style={styles.hint}>אין שורות תקינות.</Text>
      ) : (
        planned
          .slice(0, MAX_LISTED)
          .map((row) => (
            <ListRow
              key={`${row.file}-${String(row.row)}`}
              title={`${labelFor(FILE_LABELS, row.file)} · שורה ${String(row.row)}`}
              badge={labelFor(ACTION_LABELS, row.action)}
              line2={`מזהה חיצוני: ${orDash(row.external_id)}`}
            />
          ))
      )}

      <Button
        label="חזרה לייבוא"
        tone="secondary"
        onPress={() => router.push('/staff/crm/import')}
      />
    </ScrollView>
  );
}

/** One rejected row: where it is in the export, and every column that was wrong in it. */
function ErrorRow({ row }: { row: LeadImportRowResult }) {
  return (
    <Card>
      <Row label="קובץ" value={labelFor(FILE_LABELS, row.file)} />
      <Row label="שורה" value={String(row.row)} />
      <Row label="מזהה חיצוני" value={orDash(row.external_id)} />
      <Text style={styles.label}>מה לא תקין</Text>
      {row.errors.map((issue) => (
        <Text key={`${issue.column}-${issue.code}`} style={styles.body}>
          {issue.column} — {issue.message}
        </Text>
      ))}
    </Card>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  body: { fontSize: T.body, textAlign: 'right', lineHeight: 22 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  label: { fontSize: T.help, textAlign: 'right', opacity: 0.7 },
});
