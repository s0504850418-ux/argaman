import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { listPlanTemplates, updatePlanTemplate } from '@argaman/api-client';
import type { PlanTemplate } from '@argaman/api-client';
import {
  ActionRow,
  Badge,
  BottomSheet,
  ErrorPanel,
  FactsCard,
  Field,
  Note,
  NumberField,
  Row,
  SectionTitle,
  formatAmount,
  formatMoney,
  normaliseAmount,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { hebrewCount } from '@argaman/shared-types';

import { SosRateSelect, sosRateValue, useSosRateChoice } from '@/components/sos-rate-select';
import { ToggleRow } from '@/components/toggle-row';
import { Loaded, OwnerOnly } from '@/components/staff-ui';
import { useAction } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One package from the plan catalog (round 2c): the facts in one card, the
 * sites holding it as a row into their list, and the edit as a row into one
 * sheet. Editing changes the next plan made from the package and never one
 * already agreed — a site plan is a snapshot.
 */
export default function StaffPlanTemplateScreen() {
  return (
    <OwnerOnly>
      <TemplateDetail />
    </OwnerOnly>
  );
}

function TemplateDetail() {
  const { api } = useSession();
  const { id } = useLocalSearchParams<{ id: string }>();

  // The catalog is closed and read whole; the screen picks its one row.
  const load = useCallback(
    () =>
      listPlanTemplates(api).then(
        (templates) => templates.find((template) => template.id === id) ?? null,
      ),
    [api, id],
  );
  const state = useAsync(load, [api, id]);

  return (
    <Loaded state={state} notFound="המסלול לא נמצא במחירון.">
      {(template) =>
        template === null ? null : <TemplateBody template={template} reload={state.reload} />
      }
    </Loaded>
  );
}

function TemplateBody({ template, reload }: { template: PlanTemplate; reload: () => void }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const editAction = useAction();

  const linkedTitle =
    template.linked_site_count === undefined
      ? 'לקוחות במסלול זה'
      : `לקוחות במסלול זה · ${String(template.linked_site_count)}`;

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>{template.name}</Text>
      <Badge label={template.is_active ? 'פעיל' : 'הופסק'} />

      <FactsCard>
        <Row label="ביקורים בחודש" value={String(template.visits_per_month)} />
        <Row label="שעות לביקור" value={template.hours_per_visit} />
        <Row label="מחיר חודשי לפני מע״מ" value={formatMoney(template.monthly_price)} />
        <Row
          label="דמי קריאת חירום"
          value={
            template.sos_hourly_rate === null ? 'לא הוגדר' : formatMoney(template.sos_hourly_rate)
          }
        />
        <Row label="מצב" value={template.is_active ? 'פעיל — מוצע לסניפים' : 'הופסק'} />
      </FactsCard>
      {template.linked_site_count === undefined ? null : (
        <Text style={styles.hint}>
          {hebrewCount(
            template.linked_site_count,
            'לקוח אחד מחזיק במסלול הזה',
            'לקוחות מחזיקים במסלול הזה',
          )}
        </Text>
      )}

      {editAction.done === null ? null : <Text style={styles.done}>{editAction.done}</Text>}

      <ActionRow
        title={linkedTitle}
        explanation="הסניפים שהמסלול שלהם נוצר מהמסלול הזה; לחיצה פותחת את כרטיס הסניף"
        onPress={() => router.push(`/staff/plan-templates/${template.id}/sites`)}
      />

      <SectionTitle>עוד פעולות</SectionTitle>
      <ActionRow
        title="עריכת המסלול"
        explanation="השינוי חל על סניפים חדשים בלבד; סניפים קיימים נשארים כפי שסוכם איתם"
        onPress={() => {
          editAction.clear();
          setEditing(true);
        }}
      />
      {editing ? (
        <EditTemplateSheet
          template={template}
          action={editAction}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            reload();
          }}
        />
      ) : null}
    </ScrollView>
  );
}

/** The current terms, typed as numbers where they are numbers, in one sheet. */
function EditTemplateSheet({
  template,
  action,
  onClose,
  onSaved,
}: {
  template: PlanTemplate;
  action: ReturnType<typeof useAction>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { api } = useSession();
  const [name, setName] = useState(template.name);
  const [visits, setVisits] = useState(String(template.visits_per_month));
  const [hours, setHours] = useState(template.hours_per_visit);
  const [price, setPrice] = useState(formatAmount(template.monthly_price));
  const [isActive, setIsActive] = useState(template.is_active);
  const sosRate = useSosRateChoice(template.sos_hourly_rate);

  const canSubmit =
    name.trim() !== '' && visits !== '' && hours.trim() !== '' && price !== '' && sosRate.valid;

  const submit = () => {
    action.run(async () => {
      await updatePlanTemplate(api, template.id, {
        name: name.trim(),
        visits_per_month: Number(visits),
        hours_per_visit: hours.trim(),
        monthly_price: normaliseAmount(price),
        sos_hourly_rate: sosRateValue(sosRate),
        is_active: isActive,
      });
      onSaved();
    }, 'המסלול נשמר.');
  };

  return (
    <BottomSheet
      visible
      title="עריכת המסלול"
      explanation="כל המחירים לפני מע״מ."
      submitLabel="שמירת המסלול"
      cancelLabel="חזרה למסלול"
      busy={action.busy}
      submitDisabled={!canSubmit}
      onSubmit={submit}
      onClose={onClose}
    >
      <ScrollView
        style={styles.sheetScroll}
        contentContainerStyle={styles.sheetScrollContent}
        keyboardShouldPersistTaps="handled"
      >
        <Field label="שם המסלול" value={name} onChangeText={setName} editable={!action.busy} />
        <NumberField
          label="ביקורים בחודש (2 = כל שבועיים, 4 = שבועי)"
          kind="integer"
          value={visits}
          onChangeText={setVisits}
          editable={!action.busy}
        />
        <NumberField
          label="שעות לביקור (למשל 2.00)"
          kind="decimal"
          value={hours}
          onChangeText={setHours}
          editable={!action.busy}
        />
        <NumberField
          label="מחיר חודשי, לפני מע״מ (למשל 2,400)"
          kind="decimal"
          value={price}
          onChangeText={setPrice}
          editable={!action.busy}
        />
        <SosRateSelect choice={sosRate} disabled={action.busy} />
        <ToggleRow
          label="פעיל — מוצע לסניפים"
          value={isActive}
          onChange={setIsActive}
          disabled={action.busy}
        />
        <Note>השינוי חל על סניפים חדשים בלבד; סניפים קיימים נשארים כפי שסוכם איתם.</Note>
        {action.error === null ? null : (
          <ErrorPanel message={action.error} reference={action.reference} />
        )}
      </ScrollView>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  sheetScroll: { maxHeight: 420 },
  sheetScrollContent: { gap: 10 },
  done: {
    fontSize: T.body,
    fontFamily: nativeFonts.body.semibold,
    color: palette.successText,
    textAlign: 'right',
  },
});
