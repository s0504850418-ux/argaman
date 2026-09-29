import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';

import {
  createMaintenanceItem,
  createMaintenanceSurcharge,
  createSosTriggerReason,
  getMaintenanceCatalog,
  updateMaintenanceItem,
  updateMaintenanceSurcharge,
  updateMaintenanceTier,
  updateSosTriggerReason,
} from '@argaman/api-client';
import type {
  MaintenanceItem,
  MaintenanceSurcharge,
  MaintenanceTier,
  SosTriggerReason,
} from '@argaman/api-client';
import { maintenanceTierSummary } from '@argaman/client-core';
import {
  Badge,
  Button,
  Chip,
  Field,
  Note,
  NumberField,
  formatAmount,
  normaliseAmount,
  useAsync,
  useSession,
} from '@argaman/mobile-core';

import { FilterRow, FormCard, Heading, Loaded, OwnerOnly } from '@/components/staff-ui';
import { useAction } from '@/lib/staff';

import { fieldProfile, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * The maintenance catalog, as the web's `/maintenance-catalog` (DECISIONS.md
 * §36), for management to edit on the phone.
 *
 * A tier's limits are edited on its card. A new item starts from the button
 * at the top (owner instruction, part F); a surcharge or reason is added in
 * its own section. Each is retired or restored with one tap; a name is
 * corrected on the web, where there is room for a row per item. Nothing is
 * deleted.
 */
export default function StaffMaintenanceCatalogScreen() {
  return (
    <OwnerOnly>
      <Catalog />
    </OwnerOnly>
  );
}

function Catalog() {
  const { api } = useSession();
  const load = useCallback(() => getMaintenanceCatalog(api), [api]);
  const state = useAsync(load, [api]);
  const [adding, setAdding] = useState(false);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>
        כל תעריף שווה שעת עבודה אחת משעות המסלול החודשי. ההבדל הוא כמה מקבלים באותה שעה.
      </Text>
      {/* Opens at the top of the screen (owner instruction, part F); stays open for the next one. */}
      <Button
        label={adding ? 'סגירה' : 'פריט חדש'}
        tone={adding ? 'secondary' : 'primary'}
        onPress={() => setAdding((value) => !value)}
      />
      {adding ? <NewItemCard tiers={state.data?.tiers ?? []} onSaved={state.reload} /> : null}
      <Note>
        בשלב זה המחירון הוא רשימה לעיון. המערכת עדיין לא מחייבת לפיו ולא מורידה שעות מהמסלול.
      </Note>

      <Loaded state={state} notFound="מחירון האחזקה לא נטען.">
        {(catalog) => (
          <>
            {catalog.tiers.map((tier) => (
              <TierCard key={tier.id} tier={tier} onSaved={state.reload} />
            ))}

            <Heading title="תוספות במחיר קבוע" />
            {catalog.surcharges.map((row) => (
              <SurchargeCard key={row.id} surcharge={row} onSaved={state.reload} />
            ))}
            <SurchargeCard onSaved={state.reload} />

            <Heading title="עילות לקריאת חירום" />
            <ReasonToggles reasons={catalog.sos_reasons} onSaved={state.reload} />
            <NewReasonCard onSaved={state.reload} />
          </>
        )}
      </Loaded>
    </ScrollView>
  );
}

function limitValue(text: string): number | null {
  return text.trim() === '' ? null : Number(text.trim());
}

/** A tier's limits, and its items retired or restored with a tap. */
function TierCard({ tier, onSaved }: { tier: MaintenanceTier; onSaved: () => void }) {
  const { api } = useSession();
  const action = useAction();
  const toggle = useAction();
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
    }, 'המחירון נשמר.');
  };

  const flip = (item: MaintenanceItem) => {
    toggle.run(async () => {
      await updateMaintenanceItem(api, item.id, { is_active: !item.is_active });
      onSaved();
    }, 'המחירון נשמר.');
  };

  return (
    <FormCard title={tier.name} action={action} submitLabel="שמירת התעריף" onSubmit={save}>
      <Text style={styles.hint}>{maintenanceTierSummary(tier)}</Text>
      <FilterRow>
        {tier.items.map((item) => (
          <Chip
            key={item.id}
            label={item.limit_note === null ? item.name : `${item.name} (${item.limit_note})`}
            active={item.is_active}
            disabled={toggle.busy}
            onPress={() => flip(item)}
          />
        ))}
      </FilterRow>
      <Text style={styles.hint}>לחיצה על פריט משביתה אותו או מחזירה אותו.</Text>
      <NumberField
        label="מספר פריטים מרבי (ריק = ללא הגבלה)"
        kind="integer"
        value={maxItems}
        onChangeText={setMaxItems}
        editable={!action.busy}
      />
      <NumberField
        label="תיקונים מרביים מכל פריט (ריק = ללא הגבלה נפרדת)"
        kind="integer"
        value={maxRepairs}
        onChangeText={setMaxRepairs}
        editable={!action.busy}
      />
      <NumberField
        label="שעות מהמסלול החודשי (למשל 1.00)"
        kind="decimal"
        value={hours}
        onChangeText={setHours}
        editable={!action.busy}
      />
    </FormCard>
  );
}

function NewItemCard({ tiers, onSaved }: { tiers: MaintenanceTier[]; onSaved: () => void }) {
  const { api } = useSession();
  const action = useAction();
  const [tierId, setTierId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [note, setNote] = useState('');

  const save = () => {
    if (tierId === null) return;
    action.run(async () => {
      await createMaintenanceItem(api, {
        tier_id: tierId,
        name: name.trim(),
        limit_note: note.trim() === '' ? null : note.trim(),
      });
      setName('');
      setNote('');
      onSaved();
    }, 'המחירון נשמר.');
  };

  return (
    <FormCard
      title="הוספת פריט לתעריף"
      action={action}
      submitLabel="הוספה"
      onSubmit={save}
      disabled={tierId === null || name.trim() === ''}
    >
      <FilterRow>
        {tiers.map((tier) => (
          <Chip
            key={tier.id}
            label={tier.name}
            active={tierId === tier.id}
            disabled={action.busy}
            onPress={() => setTierId(tier.id)}
          />
        ))}
      </FilterRow>
      <Field label="שם הפריט" value={name} onChangeText={setName} editable={!action.busy} />
      <Field
        label='מגבלה (למשל "עד 2 מ"ר", לא חובה)'
        value={note}
        onChangeText={setNote}
        editable={!action.busy}
      />
    </FormCard>
  );
}

/** One surcharge to edit, or — with none — the form for a new one. */
function SurchargeCard({
  surcharge,
  onSaved,
}: {
  surcharge?: MaintenanceSurcharge;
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
        setName('');
        setAmount('');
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
    <FormCard
      title={surcharge?.name ?? 'הוספת תוספת'}
      action={action}
      submitLabel={surcharge === undefined ? 'הוספה' : 'שמירה'}
      onSubmit={save}
      disabled={name.trim() === '' || amount.trim() === ''}
    >
      {surcharge === undefined ? null : <Badge label={surcharge.is_active ? 'פעיל' : 'הושבת'} />}
      <Field label="שם התוספת" value={name} onChangeText={setName} editable={!action.busy} />
      <NumberField
        label="מחיר, לפני מע״מ (למשל 400)"
        kind="decimal"
        value={amount}
        onChangeText={setAmount}
        editable={!action.busy}
      />
      {surcharge === undefined ? null : (
        <FilterRow>
          <Chip
            label="פעיל"
            active={isActive}
            disabled={action.busy}
            onPress={() => setIsActive((value) => !value)}
          />
        </FilterRow>
      )}
    </FormCard>
  );
}

function ReasonToggles({ reasons, onSaved }: { reasons: SosTriggerReason[]; onSaved: () => void }) {
  const { api } = useSession();
  const toggle = useAction();

  const flip = (reason: SosTriggerReason) => {
    toggle.run(async () => {
      await updateSosTriggerReason(api, reason.id, { is_active: !reason.is_active });
      onSaved();
    }, 'המחירון נשמר.');
  };

  return (
    <FilterRow>
      {reasons.map((reason) => (
        <Chip
          key={reason.id}
          label={reason.name}
          active={reason.is_active}
          disabled={toggle.busy}
          onPress={() => flip(reason)}
        />
      ))}
    </FilterRow>
  );
}

function NewReasonCard({ onSaved }: { onSaved: () => void }) {
  const { api } = useSession();
  const action = useAction();
  const [name, setName] = useState('');

  const save = () => {
    action.run(async () => {
      await createSosTriggerReason(api, { name: name.trim() });
      setName('');
      onSaved();
    }, 'המחירון נשמר.');
  };

  return (
    <FormCard
      title="הוספת עילה"
      action={action}
      submitLabel="הוספה"
      onSubmit={save}
      disabled={name.trim() === ''}
    >
      <Field label="עילה" value={name} onChangeText={setName} editable={!action.busy} />
    </FormCard>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
