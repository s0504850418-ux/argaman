import { Alert, Linking, StyleSheet, Text } from 'react-native';

import { telephoneHref } from '@/lib/crm-helpers';

import { palette } from '@argaman/design-tokens';
/**
 * A telephone number you can press (owner instruction 8, 2026-09-24).
 *
 * The business rings from private mobile phones, so opening the dialler with
 * the number is the whole integration. Rendered as nested text, so it sits
 * inside a `Row` value like any other; a value too short to be a number is
 * shown as plain text.
 */
export function PhoneLink({ phone }: { phone: string | null | undefined }) {
  if (phone == null || phone.trim() === '') return <Text>—</Text>;
  const href = telephoneHref(phone);
  if (href === null) return <Text>{phone}</Text>;
  return (
    <Text
      style={styles.link}
      accessibilityRole="link"
      onPress={() => {
        Linking.openURL(href).catch(() => {
          Alert.alert('לא ניתן לחייג מהמכשיר הזה.');
        });
      }}
    >
      {phone}
    </Text>
  );
}

const styles = StyleSheet.create({
  link: { color: palette.blueDeep, textDecorationLine: 'underline' },
});
