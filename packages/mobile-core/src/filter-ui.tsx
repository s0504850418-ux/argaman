import { useMemo } from 'react';
import type { ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';

import { entityUiStyles } from './entity-ui-styles.ts';
import { BottomSheet } from './entity-ui.tsx';
import { useUiProfile } from './ui.tsx';

/**
 * The one "סינון" control of a list screen (round 2c principle 6): a button
 * wearing the number of filters currently narrowing the list, opening a
 * bottom sheet of closed fields with "ניקוי" and "הצגת התוצאות". This is
 * what replaces every open row of filter chips.
 *
 * In its own file rather than beside the primitives on purpose: the sheet
 * legitimately fixes its button labels ("הצגת התוצאות"), and the primitives
 * file is pinned to never carry a default label.
 */

function useStyles() {
  const profile = useUiProfile();
  return useMemo(() => entityUiStyles(profile), [profile]);
}

export function FilterButton({
  activeCount,
  onPress,
}: {
  activeCount: number;
  onPress: () => void;
}) {
  const s = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={activeCount > 0 ? `סינון, ${String(activeCount)} מסננים פעילים` : 'סינון'}
      onPress={onPress}
      style={({ pressed }) => [s.filterButton.box, pressed ? s.filterButton.pressed : null]}
    >
      <Text style={s.filterButton.label}>סינון</Text>
      {activeCount > 0 ? (
        <View style={s.filterButton.count}>
          <Text style={s.filterButton.countText}>{activeCount}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

/**
 * The panel the filter button opens. The fields inside edit draft state;
 * `onApply` commits it, `onClear` drops every filter, and closing keeps
 * what was already applied.
 */
export function FilterSheet({
  visible,
  activeCount,
  onApply,
  onClear,
  onClose,
  children,
}: {
  visible: boolean;
  activeCount: number;
  onApply: () => void;
  onClear: () => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  const s = useStyles();
  return (
    <BottomSheet
      visible={visible}
      title="סינון"
      explanation="הרשימה תציג רק מה שעונה על המסננים שנבחרו."
      submitLabel="הצגת התוצאות"
      cancelLabel="סגירה"
      onSubmit={onApply}
      onClose={onClose}
    >
      {children}
      {activeCount > 0 ? (
        <Pressable accessibilityRole="button" onPress={onClear}>
          <Text style={s.filterButton.label}>ניקוי המסננים</Text>
        </Pressable>
      ) : null}
    </BottomSheet>
  );
}
