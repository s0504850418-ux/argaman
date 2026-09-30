import { useCallback, useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { listChecklistTemplates, updateChecklistTemplate } from '@argaman/api-client';
import type { ChecklistItem, ChecklistTemplate } from '@argaman/api-client';
import {
  Button,
  ErrorPanel,
  Field,
  SectionTitle,
  formatInstant,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { hebrewCount } from '@argaman/shared-types';

import { Loaded, OwnerOnly } from '@/components/staff-ui';
import { ToggleRow } from '@/components/toggle-row';
import { optional, useAction } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One maintenance checklist, edited on its own screen (round 2c): the name,
 * the sections — added, removed, reordered — and whether the list is still
 * offered. Saving replaces the whole section list on the template.
 *
 * The key of a section is what an outcome is stored against, so it stays
 * put while the wording changes; removing a section does not touch what
 * technicians already recorded on past visits, and a reused key would make
 * two sections overwrite one another — so a duplicate is refused here.
 */
export default function StaffChecklistScreen() {
  return (
    <OwnerOnly>
      <ChecklistDetail />
    </OwnerOnly>
  );
}

function ChecklistDetail() {
  const { api } = useSession();
  const { id } = useLocalSearchParams<{ id: string }>();

  // The list is closed and read whole; the screen picks its one template.
  const load = useCallback(
    () =>
      listChecklistTemplates(api).then(
        (templates) => templates.find((template) => template.id === id) ?? null,
      ),
    [api, id],
  );
  const state = useAsync(load, [api, id]);

  return (
    <Loaded state={state} notFound="הרשימה לא נמצאה.">
      {(template) =>
        template === null ? null : (
          <ChecklistBody key={template.id} template={template} reload={state.reload} />
        )
      }
    </Loaded>
  );
}

function ChecklistBody({ template, reload }: { template: ChecklistTemplate; reload: () => void }) {
  const { api } = useSession();
  const action = useAction();

  const [name, setName] = useState(template.name);
  const [isActive, setIsActive] = useState(template.is_active);
  const [items, setItems] = useState<ChecklistItem[]>(template.items);
  const [newKey, setNewKey] = useState('');
  const [newLabel, setNewLabel] = useState('');

  const setLabel = (index: number, label: string) => {
    setItems(items.map((item, at) => (at === index ? { ...item, label } : item)));
  };
  const remove = (index: number) => {
    setItems(items.filter((_, at) => at !== index));
  };
  const move = (index: number, by: -1 | 1) => {
    const target = index + by;
    if (target < 0 || target >= items.length) return;
    const next = [...items];
    const held = next[index]!;
    next[index] = next[target]!;
    next[target] = held;
    setItems(next);
  };
  const add = () => {
    const key = newKey.trim();
    const label = newLabel.trim();
    if (key === '' || label === '' || items.some((item) => item.key === key)) return;
    setItems([...items, { key, label }]);
    setNewKey('');
    setNewLabel('');
  };

  const duplicateNewKey = newKey.trim() !== '' && items.some((item) => item.key === newKey.trim());
  const valid =
    name.trim() !== '' && items.length > 0 && items.every((item) => item.label.trim() !== '');

  const save = () => {
    action.run(async () => {
      await updateChecklistTemplate(api, template.id, {
        name: optional(name),
        items: items.map((item) => ({ key: item.key, label: item.label.trim() })),
        is_active: isActive,
      });
      reload();
    }, 'הרשימה נשמרה.');
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>{template.name}</Text>
      <Text style={styles.hint}>
        {`${hebrewCount(template.items.length, 'סעיף אחד', 'סעיפים')} · נוצרה ${formatInstant(template.created_at)}`}
      </Text>

      <Field label="שם הרשימה" value={name} onChangeText={setName} editable={!action.busy} />
      <ToggleRow
        label="פעילה"
        hint="רשימה שהוצאה משימוש נשארת על הביקורים שכבר השתמשו בה, ואינה נבחרת יותר"
        value={isActive}
        onChange={setIsActive}
        disabled={action.busy}
      />

      <SectionTitle>הסעיפים</SectionTitle>
      <Text style={styles.hint}>
        המזהה של סעיף נשאר קבוע גם אם התיאור ישתנה, וכך תוצאה שנרשמה בעבר אינה מאבדת את הסעיף שלה.
        הסרת סעיף אינה נוגעת במה שכבר מולא בביקורים.
      </Text>
      {items.map((item, index) => (
        <View key={item.key} style={styles.itemRow}>
          <Text style={styles.itemKey}>{item.key}</Text>
          <Field
            label="תיאור הסעיף"
            value={item.label}
            onChangeText={(next) => setLabel(index, next)}
            editable={!action.busy}
          />
          <View style={styles.itemButtons}>
            <Button
              label="למעלה"
              tone="ghost"
              size="sm"
              onPress={() => move(index, -1)}
              disabled={action.busy || index === 0}
            />
            <Button
              label="למטה"
              tone="ghost"
              size="sm"
              onPress={() => move(index, 1)}
              disabled={action.busy || index === items.length - 1}
            />
            <Button
              label="הסרה"
              tone="ghost"
              size="sm"
              onPress={() => remove(index)}
              disabled={action.busy}
            />
          </View>
        </View>
      ))}

      <SectionTitle>הוספת סעיף</SectionTitle>
      <Field
        label="מזהה (באנגלית, נשאר קבוע)"
        value={newKey}
        onChangeText={setNewKey}
        editable={!action.busy}
      />
      <Field label="תיאור" value={newLabel} onChangeText={setNewLabel} editable={!action.busy} />
      {duplicateNewKey ? <Text style={styles.invalid}>המזהה הזה כבר קיים ברשימה.</Text> : null}
      <Button
        label="הוספת הסעיף"
        tone="secondary"
        onPress={add}
        disabled={action.busy || newKey.trim() === '' || newLabel.trim() === '' || duplicateNewKey}
      />

      {action.error === null ? null : (
        <ErrorPanel message={action.error} reference={action.reference} />
      )}
      {action.done === null ? null : <Text style={styles.done}>{action.done}</Text>}
      <Button label="שמירת הרשימה" onPress={save} disabled={action.busy || !valid} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  itemRow: {
    gap: 6,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: palette.line,
  },
  itemKey: {
    fontSize: T.help,
    fontFamily: nativeFonts.body.semibold,
    color: palette.muted,
    textAlign: 'right',
  },
  itemButtons: { flexDirection: 'row-reverse', gap: 8 },
  invalid: { fontSize: T.help, textAlign: 'right', color: palette.errText },
  done: {
    fontSize: T.body,
    fontFamily: nativeFonts.body.semibold,
    color: palette.successText,
    textAlign: 'right',
  },
});
