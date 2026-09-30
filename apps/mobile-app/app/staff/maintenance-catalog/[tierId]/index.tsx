import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { getMaintenanceCatalog, updateMaintenanceTier } from '@argaman/api-client';
import type { MaintenanceTier } from '@argaman/api-client';
import {
  ActionRow,
  BottomSheet,
  ErrorPanel,
  FactsCard,
  NumberField,
  Row,
  SectionTitle,
  useAsync,
  useSession,
} from '@argaman/mobile-core';

import { Loaded, OwnerOnly } from '@/components/staff-ui';
import { useAction } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One maintenance tariff (round 2c): the limits in one card of facts, the
 * items as a row into their own screen, and the edit as a row into one
 * sheet. The tariff's hour is an estimate for planning and pre-approval;
 * the actual time is what leaves the plan's hours (DECISIONS.md §40).
 */
export default function StaffMaintenanceTierScreen() {
  return (
    <OwnerOnly>
      <TierDetail />
    </OwnerOnly>
  );
}

function TierDetail() {
  const { api } = useSession();
  const { tierId } = useLocalSearchParams<{ tierId: string }>();

  // The catalog is read whole, as everywhere; the screen picks its one tier.
  const load = useCallback(
    () =>
      getMaintenanceCatalog(api).then(
        (catalog) => catalog.tiers.find((tier) => tier.id === tierId) ?? null,
      ),
    [api, tierId],
  );
  const state = useAsync(load, [api, tierId]);

  return (
    <Loaded state={state} notFound="התעריף לא נמצא.">
      {(tier) => (tier === null ? null : <TierBody tier={tier} reload={state.reload} />)}
    </Loaded>
  );
}

function TierBody({ tier, reload }: { tier: MaintenanceTier; reload: () => void }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const editAction = useAction();

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>{tier.name}</Text>

      <FactsCard>
        <Row
          label="מספר פריטים מרבי"
          value={tier.max_items === null ? 'ללא הגבלה' : String(tier.max_items)}
        />
        <Row
          label="תיקונים מרביים לפריט"
          value={
            tier.max_repairs_per_item === null
              ? 'ללא הגבלה נפרדת'
              : String(tier.max_repairs_per_item)
          }
        />
        <Row label="שעות מהמסלול" value={tier.quota_hours} />
      </FactsCard>

      {editAction.done === null ? null : <Text style={styles.done}>{editAction.done}</Text>}

      <ActionRow
        title={`פריטים בתעריף · ${String(tier.items.length)}`}
        explanation="מה כלול באותה שעה: חיפוש, הכללה והוצאה של פריטים"
        onPress={() => router.push(`/staff/maintenance-catalog/${tier.id}/items`)}
      />

      <SectionTitle>עוד פעולות</SectionTitle>
      <ActionRow
        title="עריכת התעריף"
        explanation="המגבלות והשעות; המחירון עדיין רשימה לעיון ואינו מחייב"
        onPress={() => {
          editAction.clear();
          setEditing(true);
        }}
      />
      {editing ? (
        <EditTierSheet
          tier={tier}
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

function limitValue(text: string): number | null {
  return text.trim() === '' ? null : Number(text.trim());
}

/** The tariff's numbers, each with the one sentence that says what it means. */
function EditTierSheet({
  tier,
  action,
  onClose,
  onSaved,
}: {
  tier: MaintenanceTier;
  action: ReturnType<typeof useAction>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { api } = useSession();
  const [maxItems, setMaxItems] = useState(tier.max_items === null ? '' : String(tier.max_items));
  const [maxRepairs, setMaxRepairs] = useState(
    tier.max_repairs_per_item === null ? '' : String(tier.max_repairs_per_item),
  );
  const [hours, setHours] = useState(tier.quota_hours);

  const save = () => {
    action.run(async () => {
      await updateMaintenanceTier(api, tier.id, {
        max_items: limitValue(maxItems),
        max_repairs_per_item: limitValue(maxRepairs),
        quota_hours: hours.trim(),
      });
      onSaved();
    }, 'התעריף נשמר.');
  };

  return (
    <BottomSheet
      visible
      title="עריכת התעריף"
      explanation="השינוי חל על מה שהתעריף אומר מעכשיו; שום חיוב אינו יוצא ממנו עדיין."
      submitLabel="שמירת התעריף"
      cancelLabel="חזרה לתעריף"
      busy={action.busy}
      submitDisabled={hours.trim() === ''}
      onSubmit={save}
      onClose={onClose}
    >
      <NumberField
        label="מספר פריטים מרבי"
        kind="integer"
        value={maxItems}
        onChangeText={setMaxItems}
        editable={!action.busy}
      />
      <Text style={styles.fieldHint}>כמה פריטים שונים נכנסים בשימוש אחד; ריק = ללא הגבלה.</Text>
      <NumberField
        label="תיקונים מרביים לפריט"
        kind="integer"
        value={maxRepairs}
        onChangeText={setMaxRepairs}
        editable={!action.busy}
      />
      <Text style={styles.fieldHint}>כמה פעמים מתקנים כל פריט; ריק = ללא הגבלה נפרדת.</Text>
      <NumberField
        label="שעות מהמסלול (למשל 1.00)"
        kind="decimal"
        value={hours}
        onChangeText={setHours}
        editable={!action.busy}
      />
      <Text style={styles.fieldHint}>
        הערכה לתכנון ולאישור מראש; מהמסלול יורד הזמן שבוצע בפועל.
      </Text>
      {action.error === null ? null : (
        <ErrorPanel message={action.error} reference={action.reference} />
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  fieldHint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  done: {
    fontSize: T.body,
    fontFamily: nativeFonts.body.semibold,
    color: palette.successText,
    textAlign: 'right',
  },
});
