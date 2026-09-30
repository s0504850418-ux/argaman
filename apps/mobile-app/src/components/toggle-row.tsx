import { StyleSheet, Switch, Text, View } from 'react-native';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One yes-or-no inside a form (round 2c): a label on the right, the system's
 * switch on the left, coloured by the tokens. This replaces the selection
 * chip that used to stand for a boolean ("פעיל", "שכר"), now that chips are
 * reserved for the one quick two-tab row.
 */
export function ToggleRow({
  label,
  hint,
  value,
  onChange,
  disabled = false,
}: {
  label: string;
  /** One short sentence under the label, when the flag needs one. */
  hint?: string;
  value: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <View style={styles.row}>
      <View style={styles.text}>
        <Text style={styles.label}>{label}</Text>
        {hint === undefined ? null : <Text style={styles.hint}>{hint}</Text>}
      </View>
      <Switch
        accessibilityLabel={label}
        value={value}
        onValueChange={onChange}
        disabled={disabled}
        trackColor={{ true: palette.blue, false: palette.sand }}
        thumbColor={palette.white}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  text: { flexShrink: 1, gap: 2 },
  label: {
    fontSize: T.label,
    fontFamily: nativeFonts.body.semibold,
    color: palette.ink,
    textAlign: 'right',
  },
  hint: {
    fontSize: T.help,
    fontFamily: nativeFonts.body.regular,
    color: palette.muted,
    textAlign: 'right',
  },
});
