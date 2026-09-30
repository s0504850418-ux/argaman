import { useCallback, useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import {
  createMaintenanceItem,
  getMaintenanceCatalog,
  updateMaintenanceItem,
} from '@argaman/api-client';
import type { MaintenanceItem, MaintenanceTier } from '@argaman/api-client';
import {
  ActionRow,
  BottomSheet,
  Button,
  ClosedSelect,
  ErrorPanel,
  Field,
  SearchField,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { hebrewCount } from '@argaman/shared-types';

import { Loaded, OwnerOnly } from '@/components/staff-ui';
import { ToggleRow } from '@/components/toggle-row';
import { useAction } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * The items one tariff includes (round 2c): the one search box, the one
 * closed showing filter, and a toggle per item — the same retire-or-restore
 * the catalog always had, item by item, plus everything at once. Nothing is
 * deleted; an item off the list stays on the work that used it.
 */
export default function StaffMaintenanceItemsScreen() {
  return (
    <OwnerOnly>
      <TierItems />
    </OwnerOnly>
  );
}

type Showing = 'all' | 'included' | 'excluded';

function TierItems() {
  const { api } = useSession();
  const { tierId } = useLocalSearchParams<{ tierId: string }>();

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
      {(tier) => (tier === null ? null : <ItemsBody tier={tier} reload={state.reload} />)}
    </Loaded>
  );
}

function ItemsBody({ tier, reload }: { tier: MaintenanceTier; reload: () => void }) {
  const { api } = useSession();
  const toggle = useAction();
  const bulk = useAction();
  const [search, setSearch] = useState('');
  const [showing, setShowing] = useState<Showing>('all');
  const [adding, setAdding] = useState(false);

  const needle = search.trim();
  const shown = tier.items.filter((item) => {
    if (showing === 'included' && !item.is_active) return false;
    if (showing === 'excluded' && item.is_active) return false;
    if (needle === '') return true;
    return item.name.includes(needle) || (item.limit_note?.includes(needle) ?? false);
  });

  const flip = (item: MaintenanceItem) => {
    toggle.run(async () => {
      await updateMaintenanceItem(api, item.id, { is_active: !item.is_active });
      reload();
    }, 'המחירון נשמר.');
  };

  /** Includes or excludes every item the screen currently shows, one by one. */
  const setAll = (isActive: boolean) => {
    const changing = shown.filter((item) => item.is_active !== isActive);
    if (changing.length === 0) return;
    bulk.run(async () => {
      await Promise.all(
        changing.map((item) => updateMaintenanceItem(api, item.id, { is_active: isActive })),
      );
      reload();
    }, 'המחירון נשמר.');
  };

  const busy = toggle.busy || bulk.busy;

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>{tier.name}</Text>
      <Text style={styles.hint}>
        {`${hebrewCount(tier.items.length, 'פריט אחד בתעריף', 'פריטים בתעריף')} · פריט כלול נכנס לשעת התעריף; פריט שהוצא נשאר על עבודות שכבר השתמשו בו`}
      </Text>

      <SearchField value={search} onChangeText={setSearch} placeholder="חיפוש בפריטים" />
      <ClosedSelect
        label="הצגה"
        value={showing}
        onChange={(next) => setShowing(next as Showing)}
        options={[
          { value: 'all', label: 'הכול' },
          { value: 'included', label: 'כלולים' },
          { value: 'excluded', label: 'לא כלולים' },
        ]}
      />
      <View style={styles.bulkRow}>
        <Button
          label="בחירת הכול"
          tone="secondary"
          size="sm"
          onPress={() => setAll(true)}
          disabled={busy}
        />
        <Button
          label="ניקוי"
          tone="secondary"
          size="sm"
          onPress={() => setAll(false)}
          disabled={busy}
        />
      </View>

      {(toggle.done ?? bulk.done) ? (
        <Text style={styles.done}>{toggle.done ?? bulk.done}</Text>
      ) : null}
      {toggle.error === null ? null : (
        <ErrorPanel message={toggle.error} reference={toggle.reference} />
      )}
      {bulk.error === null ? null : <ErrorPanel message={bulk.error} reference={bulk.reference} />}

      {shown.length === 0 ? (
        <Text style={styles.hint}>אין פריטים שעונים על הסינון הזה.</Text>
      ) : (
        shown.map((item) => (
          <ToggleRow
            key={item.id}
            label={item.name}
            {...(item.limit_note === null ? {} : { hint: item.limit_note })}
            value={item.is_active}
            onChange={() => flip(item)}
            disabled={busy}
          />
        ))
      )}

      <ActionRow
        title="הוספת פריט לתעריף"
        explanation="פריט חדש שנכלל בשעת התעריף הזה"
        onPress={() => setAdding(true)}
      />
      {adding ? (
        <NewItemSheet
          tierId={tier.id}
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            reload();
          }}
        />
      ) : null}
    </ScrollView>
  );
}

function NewItemSheet({
  tierId,
  onClose,
  onSaved,
}: {
  tierId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { api } = useSession();
  const action = useAction();
  const [name, setName] = useState('');
  const [note, setNote] = useState('');

  const save = () => {
    action.run(async () => {
      await createMaintenanceItem(api, {
        tier_id: tierId,
        name: name.trim(),
        limit_note: note.trim() === '' ? null : note.trim(),
      });
      onSaved();
    }, 'המחירון נשמר.');
  };

  return (
    <BottomSheet
      visible
      title="הוספת פריט לתעריף"
      explanation="הפריט נכלל בתעריף הזה מרגע השמירה."
      submitLabel="הוספת הפריט"
      cancelLabel="חזרה לפריטים"
      busy={action.busy}
      submitDisabled={name.trim() === ''}
      onSubmit={save}
      onClose={onClose}
    >
      <Field label="שם הפריט" value={name} onChangeText={setName} editable={!action.busy} />
      <Field
        label='מגבלה (למשל "עד 2 מ"ר", לא חובה)'
        value={note}
        onChangeText={setNote}
        editable={!action.busy}
      />
      {action.error === null ? null : (
        <ErrorPanel message={action.error} reference={action.reference} />
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  bulkRow: { flexDirection: 'row-reverse', gap: 8 },
  done: {
    fontSize: T.body,
    fontFamily: nativeFonts.body.semibold,
    color: palette.successText,
    textAlign: 'right',
  },
});
