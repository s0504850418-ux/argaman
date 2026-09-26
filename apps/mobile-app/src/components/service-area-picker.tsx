import { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { listServiceAreas } from '@argaman/api-client';
import { SERVICE_AREA_LABELS, serviceAreaChoices } from '@argaman/client-core';
import { Chip, Field, useAsync, useSession } from '@argaman/mobile-core';

import { FilterRow, Picker } from '@/components/staff-ui';

/**
 * "אזור שירות": one of the areas already in use, or a new one — the web's
 * `ServiceAreaField` on the phone (owner instruction, part E, 2026-09-27).
 *
 * The areas come from `GET /service-areas`; "אזור חדש…" opens a text field.
 * `value` is what the form sends, and the server stores it in the spelling
 * already in use. The record's own area is always offered and preselected,
 * even before the list arrives or when it failed (client-core
 * `serviceAreaChoices`), so saving never clears it by accident.
 */
export function ServiceAreaPicker({
  label = 'אזור שירות',
  value,
  onChange,
  disabled = false,
}: {
  label?: string;
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
}) {
  const { api } = useSession();
  const load = useCallback(() => listServiceAreas(api), [api]);
  const areas = useAsync(load, [api]);
  const [typing, setTyping] = useState(false);
  const { options, selected } = serviceAreaChoices(areas.data ?? [], typing ? null : value);

  return (
    <View style={styles.block}>
      <Picker
        label={label}
        options={options.map((area) => ({ value: area, label: area }))}
        value={selected === '' ? null : selected}
        onChange={(next) => {
          setTyping(false);
          onChange(next ?? '');
        }}
        disabled={disabled}
      />
      <FilterRow>
        <Chip
          label={SERVICE_AREA_LABELS.none}
          active={!typing && selected === ''}
          disabled={disabled}
          onPress={() => {
            setTyping(false);
            onChange('');
          }}
        />
        <Chip
          label={SERVICE_AREA_LABELS.new}
          active={typing}
          disabled={disabled}
          onPress={() => {
            setTyping(true);
            onChange('');
          }}
        />
      </FilterRow>
      {typing ? (
        <Field
          label={SERVICE_AREA_LABELS.typed}
          value={value}
          onChangeText={onChange}
          editable={!disabled}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  block: { gap: 6 },
});
