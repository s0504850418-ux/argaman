import { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import type { ChecklistTemplate } from '@argaman/api-client';
import type { MaintenanceRowDraft } from '@argaman/client-core';
import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';
import { Button, ClosedSelect, DateField, Field, NumberField } from '@argaman/mobile-core';
import type { ClosedSelectGroup } from '@argaman/mobile-core';
import { MAINTENANCE_FREQUENCY_LABELS } from '@argaman/shared-types';

const T = fieldProfile.text;

/**
 * "+ הוספת שורה" of the preventive-maintenance plan (round 2d part 2,
 * decisions 1-3): one closed type select — the active checklist templates,
 * then the free labels already used anywhere, then "אחר" which opens the one
 * free-text field — a whole quantity, a closed frequency, and an optional
 * anchor that defaults to the plan's start. Used by the setup wizard and by
 * the site card's plan screen, so the two never drift.
 */

export const MAINTENANCE_FREQUENCIES = [1, 2, 3, 6, 12] as const;

const OTHER = 'other';

export function MaintenanceRowForm({
  templates,
  usedLabels,
  anchorHint,
  onAdd,
}: {
  templates: readonly ChecklistTemplate[];
  usedLabels: readonly string[];
  /** What an empty anchor means, e.g. the plan's start date. */
  anchorHint: string;
  onAdd: (draft: MaintenanceRowDraft) => void;
}) {
  const [choice, setChoice] = useState<string | null>(null);
  const [freeLabel, setFreeLabel] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [frequency, setFrequency] = useState('3');
  const [anchor, setAnchor] = useState('');

  const groups: ClosedSelectGroup[] = useMemo(() => {
    const active = templates.filter((template) => template.is_active);
    const known = new Set(active.map((template) => template.name));
    const reusable = usedLabels.filter((label) => !known.has(label));
    return [
      ...(active.length > 0
        ? [
            {
              label: 'בדיקות תחזוקה',
              options: active.map((template) => ({
                value: `t:${template.id}`,
                label: template.name,
              })),
            },
          ]
        : []),
      ...(reusable.length > 0
        ? [
            {
              label: 'שימשו בעבר',
              options: reusable.map((label) => ({ value: `l:${label}`, label })),
            },
          ]
        : []),
      { label: '', options: [{ value: OTHER, label: 'אחר — הקלדה חופשית' }] },
    ];
  }, [templates, usedLabels]);

  const quantityValue = Number(quantity);
  const ready =
    choice !== null &&
    (choice !== OTHER || freeLabel.trim() !== '') &&
    Number.isInteger(quantityValue) &&
    quantityValue >= 1;

  const add = () => {
    if (!ready || choice === null) return;
    const template = choice.startsWith('t:')
      ? templates.find((item) => item.id === choice.slice(2))
      : undefined;
    onAdd({
      templateId: template?.id ?? null,
      label: template?.name ?? (choice === OTHER ? freeLabel.trim() : choice.slice(2)),
      quantity: quantityValue,
      frequencyMonths: Number(frequency),
      anchorDate: anchor === '' ? null : anchor,
    });
    setChoice(null);
    setFreeLabel('');
    setQuantity('1');
    setFrequency('3');
    setAnchor('');
  };

  return (
    <View style={styles.form}>
      <Text style={styles.title}>+ הוספת שורה</Text>
      <ClosedSelect
        label="סוג ציוד או ביקורת"
        groups={groups}
        value={choice}
        onChange={setChoice}
      />
      {choice === OTHER ? (
        <Field label="סוג הציוד (חופשי)" value={freeLabel} onChangeText={setFreeLabel} />
      ) : null}
      <NumberField label="כמות" kind="integer" value={quantity} onChangeText={setQuantity} />
      <ClosedSelect
        label="כל כמה זמן"
        value={frequency}
        onChange={(next) => setFrequency(next ?? '3')}
        options={MAINTENANCE_FREQUENCIES.map((months) => ({
          value: String(months),
          label: MAINTENANCE_FREQUENCY_LABELS[months]!,
        }))}
      />
      <DateField label={`תאריך התחלה (ריק = ${anchorHint})`} value={anchor} onChange={setAnchor} />
      <Button label="הוספת שורה" tone="secondary" onPress={add} disabled={!ready} />
    </View>
  );
}

const styles = StyleSheet.create({
  form: { gap: 10 },
  title: {
    fontSize: T.label,
    fontFamily: nativeFonts.heading.bold,
    color: palette.ink,
    textAlign: 'right',
  },
});
