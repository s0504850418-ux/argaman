import { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { listServiceAreas } from '@argaman/api-client';
import { SERVICE_AREA_LABELS, serviceAreaChoices } from '@argaman/client-core';
import { ClosedSelect, Field, useAsync, useSession } from '@argaman/mobile-core';

/**
 * "אזור שירות": one closed select that opens to the whole list (fix run
 * 2026-10-01, finding 1 — the chip row is gone): the areas already in use,
 * "ללא אזור", and "אזור חדש…" inside the same list, which opens the text
 * field below.
 *
 * The areas come from `GET /service-areas`; `value` is what the form sends,
 * and the server stores it in the spelling already in use. The record's own
 * area is always offered and preselected, even before the list arrives or
 * when it failed (client-core `serviceAreaChoices`), so saving never clears
 * it by accident.
 */

/** The in-list marker for "אזור חדש…" — never sent; typing replaces it. */
const NEW_AREA = '__new__';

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
      <ClosedSelect
        label={label}
        options={[
          { value: '', label: SERVICE_AREA_LABELS.none },
          ...options.map((area) => ({ value: area, label: area })),
          { value: NEW_AREA, label: SERVICE_AREA_LABELS.new },
        ]}
        value={typing ? NEW_AREA : selected}
        onChange={(next) => {
          if (next === NEW_AREA) {
            setTyping(true);
            onChange('');
            return;
          }
          setTyping(false);
          onChange(next ?? '');
        }}
        placeholder={SERVICE_AREA_LABELS.none}
        disabled={disabled}
      />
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
