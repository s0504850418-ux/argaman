import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import {
  createMaintenanceSurcharge,
  createSosTriggerReason,
  getMaintenanceCatalog,
  updateMaintenanceSurcharge,
  updateSosTriggerReason,
} from '@argaman/api-client';
import type { MaintenanceSurcharge, MaintenanceTier, SosTriggerReason } from '@argaman/api-client';
import {
  ActionRow,
  BottomSheet,
  ErrorPanel,
  Field,
  ListRow,
  Note,
  NumberField,
  formatAmount,
  formatMoney,
  normaliseAmount,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { hebrewCount } from '@argaman/shared-types';

import { Heading, Loaded, OwnerOnly } from '@/components/staff-ui';
import { ToggleRow } from '@/components/toggle-row';
import { useAction } from '@/lib/staff';

import { fieldProfile, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * The maintenance catalog, as the web's `/maintenance-catalog` (DECISIONS.md
 * §36), in the round-2c language: each tariff is a compact row opening its
 * own screen; the fixed-price surcharges and the emergency reasons are rows
 * whose edits open sheets. Nothing is deleted — a row is retired or
 * restored.
 */
export default function StaffMaintenanceCatalogScreen() {
  return (
    <OwnerOnly>
      <Catalog />
    </OwnerOnly>
  );
}

/** "עד 5 פריטים · 3 תיקונים לפריט · שעה אחת" (tier ג: "פריט אחד"). */
function tierLine(tier: {
  max_items: number | null;
  max_repairs_per_item: number | null;
  quota_hours: string;
}): string {
  const parts: string[] = [];
  if (tier.max_items !== null) {
    parts.push(
      tier.max_items === 1 ? 'פריט אחד' : `עד ${hebrewCount(tier.max_items, 'פריט אחד', 'פריטים')}`,
    );
  }
  if (tier.max_repairs_per_item !== null) {
    parts.push(hebrewCount(tier.max_repairs_per_item, 'תיקון אחד לפריט', 'תיקונים לפריט'));
  }
  parts.push(tier.quota_hours === '1.00' ? 'שעה אחת' : `${tier.quota_hours} שעות`);
  return parts.join(' · ');
}

type Sheet =
  | { kind: 'new-surcharge' }
  | { kind: 'edit-surcharge'; surcharge: MaintenanceSurcharge }
  | { kind: 'new-reason' }
  | { kind: 'edit-reason'; reason: SosTriggerReason }
  | null;

function Catalog() {
  const { api } = useSession();
  const router = useRouter();
  const load = useCallback(() => getMaintenanceCatalog(api), [api]);
  const state = useAsync(load, [api]);
  const [sheet, setSheet] = useState<Sheet>(null);

  const close = () => setSheet(null);
  const saved = () => {
    setSheet(null);
    state.reload();
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>
        כל תעריף שווה שעת עבודה אחת משעות המסלול החודשי. ההבדל הוא כמה מקבלים באותה שעה.
      </Text>
      <Note>
        בשלב זה המחירון הוא רשימה לעיון. המערכת עדיין לא מחייבת לפיו ולא מורידה שעות מהמסלול.
      </Note>

      <Loaded state={state} notFound="מחירון האחזקה לא נטען.">
        {(catalog) => (
          <>
            {catalog.tiers.map((tier: MaintenanceTier) => (
              <ListRow
                key={tier.id}
                title={tier.name}
                line2={tierLine(tier)}
                onPress={() => router.push(`/staff/maintenance-catalog/${tier.id}`)}
              />
            ))}

            <Heading title="תוספות במחיר קבוע" />
            {catalog.surcharges.map((surcharge) => (
              <ListRow
                key={surcharge.id}
                title={surcharge.name}
                {...(surcharge.is_active ? {} : { badge: 'הושבת' })}
                line2={`${formatMoney(surcharge.amount)} לפני מע״מ`}
                onPress={() => setSheet({ kind: 'edit-surcharge', surcharge })}
              />
            ))}
            <ActionRow
              title="הוספת תוספת"
              explanation="עבודה במחיר קבוע שמוצעת מעבר לתעריפים"
              onPress={() => setSheet({ kind: 'new-surcharge' })}
            />

            <Heading title="עילות לקריאת חירום" />
            {catalog.sos_reasons.map((reason) => (
              <ListRow
                key={reason.id}
                title={reason.name}
                {...(reason.is_active ? {} : { badge: 'הושבתה' })}
                onPress={() => setSheet({ kind: 'edit-reason', reason })}
              />
            ))}
            <ActionRow
              title="הוספת עילה"
              explanation="סיבה שפתיחת קריאת חירום נשענת עליה"
              onPress={() => setSheet({ kind: 'new-reason' })}
            />
          </>
        )}
      </Loaded>

      {sheet?.kind === 'new-surcharge' ? <SurchargeSheet onClose={close} onSaved={saved} /> : null}
      {sheet?.kind === 'edit-surcharge' ? (
        <SurchargeSheet surcharge={sheet.surcharge} onClose={close} onSaved={saved} />
      ) : null}
      {sheet?.kind === 'new-reason' ? <ReasonSheet onClose={close} onSaved={saved} /> : null}
      {sheet?.kind === 'edit-reason' ? (
        <ReasonSheet reason={sheet.reason} onClose={close} onSaved={saved} />
      ) : null}
    </ScrollView>
  );
}

/** One surcharge to edit, or — with none — the form for a new one, in a sheet. */
function SurchargeSheet({
  surcharge,
  onClose,
  onSaved,
}: {
  surcharge?: MaintenanceSurcharge;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { api } = useSession();
  const action = useAction();
  const [name, setName] = useState(surcharge?.name ?? '');
  const [amount, setAmount] = useState(formatAmount(surcharge?.amount));
  const [isActive, setIsActive] = useState(surcharge?.is_active ?? true);

  const save = () => {
    action.run(async () => {
      if (surcharge === undefined) {
        await createMaintenanceSurcharge(api, {
          name: name.trim(),
          amount: normaliseAmount(amount),
        });
      } else {
        await updateMaintenanceSurcharge(api, surcharge.id, {
          name: name.trim(),
          amount: normaliseAmount(amount),
          is_active: isActive,
        });
      }
      onSaved();
    }, 'המחירון נשמר.');
  };

  return (
    <BottomSheet
      visible
      title={surcharge?.name ?? 'הוספת תוספת'}
      explanation="תוספת במחיר קבוע, לפני מע״מ. תוספת שהושבתה אינה מוצעת יותר ואינה נמחקת."
      submitLabel="שמירת התוספת"
      cancelLabel="חזרה למחירון"
      busy={action.busy}
      submitDisabled={name.trim() === '' || amount.trim() === ''}
      onSubmit={save}
      onClose={onClose}
    >
      <Field label="שם התוספת" value={name} onChangeText={setName} editable={!action.busy} />
      <NumberField
        label="מחיר, לפני מע״מ (למשל 400)"
        kind="decimal"
        value={amount}
        onChangeText={setAmount}
        editable={!action.busy}
      />
      {surcharge === undefined ? null : (
        <ToggleRow label="פעיל" value={isActive} onChange={setIsActive} disabled={action.busy} />
      )}
      {action.error === null ? null : (
        <ErrorPanel message={action.error} reference={action.reference} />
      )}
    </BottomSheet>
  );
}

/** One emergency reason to edit, or — with none — the form for a new one. */
function ReasonSheet({
  reason,
  onClose,
  onSaved,
}: {
  reason?: SosTriggerReason;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { api } = useSession();
  const action = useAction();
  const [name, setName] = useState(reason?.name ?? '');
  const [isActive, setIsActive] = useState(reason?.is_active ?? true);

  const save = () => {
    action.run(async () => {
      if (reason === undefined) {
        await createSosTriggerReason(api, { name: name.trim() });
      } else {
        await updateSosTriggerReason(api, reason.id, {
          name: name.trim(),
          is_active: isActive,
        });
      }
      onSaved();
    }, 'המחירון נשמר.');
  };

  return (
    <BottomSheet
      visible
      title={reason?.name ?? 'הוספת עילה'}
      explanation="עילה שהושבתה אינה מוצעת יותר ואינה נמחקת."
      submitLabel="שמירת העילה"
      cancelLabel="חזרה למחירון"
      busy={action.busy}
      submitDisabled={name.trim() === ''}
      onSubmit={save}
      onClose={onClose}
    >
      <Field label="עילה" value={name} onChangeText={setName} editable={!action.busy} />
      {reason === undefined ? null : (
        <ToggleRow label="פעילה" value={isActive} onChange={setIsActive} disabled={action.busy} />
      )}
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
