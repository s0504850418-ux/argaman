import { useCallback, useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import {
  createMaintenancePlanRow,
  getSite,
  listChecklistTemplates,
  listMaintenanceLabels,
  listSiteMaintenancePlan,
  updateMaintenancePlanRow,
} from '@argaman/api-client';
import type { MaintenancePlanRow } from '@argaman/api-client';
import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';
import {
  BottomSheet,
  Button,
  ClosedSelect,
  DateField,
  ErrorPanel,
  Field,
  ListRow,
  Note,
  NumberField,
  Row,
  formatIsoDate,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { MAINTENANCE_FREQUENCY_LABELS, hebrewCount } from '@argaman/shared-types';

import { MaintenanceRowForm } from '@/components/maintenance-row-form';
import { Heading, Loaded, OwnerOnly } from '@/components/staff-ui';
import { useAction } from '@/lib/staff';

const T = fieldProfile.text;

/**
 * "תוכנית תחזוקה מונעת" של סניף (round 2d part 2, decision 4ב): the compact
 * list of rows — what, how many, how often, when next — "+ הוספת שורה", a
 * sheet that edits a row, and removal that is deactivation: nothing is
 * deleted and the history stays readable. The technician meets what is due
 * on the visit itself, never here.
 */
export default function SiteMaintenancePlanScreen() {
  return (
    <OwnerOnly>
      <PlanScreen />
    </OwnerOnly>
  );
}

const FREQUENCIES = [1, 2, 3, 6, 12] as const;

function frequencyLabel(months: number): string {
  return MAINTENANCE_FREQUENCY_LABELS[months] ?? `כל ${String(months)} חודשים`;
}

function PlanScreen() {
  const { api } = useSession();
  const params = useLocalSearchParams<{ siteId: string }>();
  const siteId = params.siteId;
  const action = useAction();

  const [opened, setOpened] = useState<MaintenancePlanRow | null>(null);
  const [label, setLabel] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [frequency, setFrequency] = useState('3');
  const [anchor, setAnchor] = useState('');

  const load = useCallback(
    async () => ({
      site: await getSite(api, siteId),
      rows: await listSiteMaintenancePlan(api, siteId),
      templates: await listChecklistTemplates(api).catch(() => []),
      usedLabels: await listMaintenanceLabels(api).catch(() => []),
    }),
    [api, siteId],
  );
  const state = useAsync(load, [api, siteId]);

  const openRow = (row: MaintenancePlanRow) => {
    setOpened(row);
    setLabel(row.equipment_label);
    setQuantity(String(row.quantity));
    setFrequency(String(row.frequency_months));
    setAnchor(row.anchor_date);
  };

  const save = (row: MaintenancePlanRow) => {
    action.run(async () => {
      await updateMaintenancePlanRow(api, siteId, row.id, {
        equipment_label: row.template_id === null ? label.trim() : null,
        quantity: Number(quantity),
        frequency_months: Number(frequency),
        anchor_date: anchor,
        expected_version: row.version,
      });
      setOpened(null);
      state.reload();
      return 'השורה עודכנה.';
    });
  };

  const toggle = (row: MaintenancePlanRow) => {
    action.run(async () => {
      await updateMaintenancePlanRow(api, siteId, row.id, { active: !row.active });
      setOpened(null);
      state.reload();
      return row.active ? 'השורה הושבתה. דבר לא נמחק.' : 'השורה הופעלה מחדש.';
    });
  };

  return (
    <Loaded state={state} notFound="הסניף לא נמצא.">
      {(data) => {
        const active = data.rows.filter((row) => row.active);
        const disabled = data.rows.filter((row) => !row.active);
        return (
          <ScrollView contentContainerStyle={styles.content}>
            <Text style={styles.heading}>תוכנית תחזוקה מונעת · {data.site.name}</Text>
            <Text style={styles.hint}>
              מה נבדק בכל ביקור, כל כמה זמן ובאיזו כמות — לפי מה שסוכם עם הלקוח. הטכנאי רואה בביקור
              רק שורות שהגיע מועדן. הכמות היא מידע לטכנאי — בלי השפעה על זמן או מחיר.
            </Text>

            {action.done === null ? null : <Text style={styles.done}>{action.done}</Text>}
            {action.error === null ? null : (
              <ErrorPanel message={action.error} reference={action.reference} />
            )}

            <Heading
              title={
                active.length === 0
                  ? 'שורות התוכנית'
                  : `שורות התוכנית · ${hebrewCount(active.length, 'שורה אחת', 'שורות')}`
              }
            />
            {active.length === 0 ? (
              <Note>התוכנית ריקה. אפשר להוסיף שורה למטה.</Note>
            ) : (
              active.map((row) => (
                <ListRow
                  key={row.id}
                  title={`${row.equipment_label} · ${hebrewCount(row.quantity, 'פריט אחד', 'פריטים')}`}
                  {...(row.due_now !== null
                    ? {
                        badge: row.due_now.overdue ? 'באיחור' : 'הגיע מועד',
                        badgeTone: row.due_now.overdue ? 'cancelled' : 'inProgress',
                      }
                    : {})}
                  line2={`${frequencyLabel(row.frequency_months)} · המועד הבא: ${formatIsoDate(row.next_due)}`}
                  line3={
                    row.last_completed === null
                      ? 'עוד לא בוצע'
                      : `בוצע לאחרונה ${formatIsoDate(row.last_completed.due_date)}`
                  }
                  onPress={() => openRow(row)}
                />
              ))
            )}

            {disabled.length > 0 ? (
              <>
                <Heading title="שורות שהושבתו" description="דבר אינו נמחק; אפשר להפעיל מחדש." />
                {disabled.map((row) => (
                  <ListRow
                    key={row.id}
                    title={row.equipment_label}
                    badge="הושבתה"
                    badgeTone="cancelled"
                    line2={`${hebrewCount(row.quantity, 'פריט אחד', 'פריטים')} · ${frequencyLabel(row.frequency_months)}`}
                    onPress={() => openRow(row)}
                  />
                ))}
              </>
            ) : null}

            <Heading title="הוספת שורה" />
            <MaintenanceRowForm
              templates={data.templates}
              usedLabels={data.usedLabels}
              anchorHint="תחילת המסלול"
              onAdd={(draft) => {
                action.run(async () => {
                  await createMaintenancePlanRow(api, siteId, {
                    template_id: draft.templateId,
                    equipment_label: draft.templateId === null ? draft.label : null,
                    quantity: draft.quantity,
                    frequency_months: draft.frequencyMonths,
                    anchor_date: draft.anchorDate,
                  });
                  state.reload();
                  return 'השורה נוספה.';
                });
              }}
            />

            <BottomSheet
              visible={opened !== null}
              title={opened === null ? '' : `עריכת השורה · ${opened.equipment_label}`}
              explanation="שינוי תדירות או תאריך התחלה משנה מועדים עתידיים בלבד: מה שכבר סומן אינו חוזר."
              submitLabel={action.busy ? 'שומר…' : 'שמירה'}
              cancelLabel="סגירה"
              busy={action.busy}
              onSubmit={() => {
                if (opened !== null) save(opened);
              }}
              onClose={() => setOpened(null)}
            >
              {opened === null ? null : (
                <>
                  <Row label="המועד הבא" value={formatIsoDate(opened.next_due)} />
                  <Row
                    label="בוצע לאחרונה"
                    value={
                      opened.last_completed === null
                        ? 'עוד לא בוצע'
                        : `${formatIsoDate(opened.last_completed.due_date)} · ${opened.last_completed.completed_by_name ?? ''}`
                    }
                  />
                  {opened.template_id === null ? (
                    <Field label="סוג הציוד" value={label} onChangeText={setLabel} />
                  ) : (
                    <Row label="סוג הציוד" value={`${opened.equipment_label} (מתבנית הבדיקות)`} />
                  )}
                  <NumberField
                    label="כמות"
                    kind="integer"
                    value={quantity}
                    onChangeText={setQuantity}
                  />
                  <ClosedSelect
                    label="כל כמה זמן"
                    value={frequency}
                    onChange={(next) => setFrequency(next ?? '3')}
                    options={FREQUENCIES.map((months) => ({
                      value: String(months),
                      label: frequencyLabel(months),
                    }))}
                  />
                  <DateField label="תאריך התחלה" value={anchor} onChange={setAnchor} />
                  <Button
                    label={opened.active ? 'השבתת השורה — דבר לא נמחק' : 'הפעלת השורה מחדש'}
                    tone="secondary"
                    onPress={() => toggle(opened)}
                    disabled={action.busy}
                  />
                </>
              )}
            </BottomSheet>
          </ScrollView>
        );
      }}
    </Loaded>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: {
    fontSize: T.screenTitle,
    fontFamily: nativeFonts.heading.extrabold,
    color: palette.ink,
    textAlign: 'right',
  },
  hint: {
    fontSize: T.help,
    fontFamily: nativeFonts.body.regular,
    color: palette.muted,
    textAlign: 'right',
    lineHeight: 19,
  },
  done: {
    fontSize: T.body,
    fontFamily: nativeFonts.heading.bold,
    color: palette.successText,
    textAlign: 'right',
  },
});
