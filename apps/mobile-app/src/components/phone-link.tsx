import { useState } from 'react';
import { Linking, StyleSheet, Text } from 'react-native';

import { telephoneHref } from '@/lib/crm-helpers';

import { palette } from '@argaman/design-tokens';
/**
 * A telephone number you can press (owner instruction 8, 2026-09-24).
 *
 * The business rings from private mobile phones, so opening the dialler with
 * the number is the whole integration. Rendered as nested text, so it sits
 * inside a `Row` value like any other; a value too short to be a number is
 * shown as plain text. A device with no dialler says so inline (round 2b
 * item 5: the app's own notice, never the system's Alert).
 */
export function PhoneLink({ phone }: { phone: string | null | undefined }) {
  const [failed, setFailed] = useState(false);
  if (phone == null || phone.trim() === '') return <Text>—</Text>;
  const href = telephoneHref(phone);
  if (href === null) return <Text>{phone}</Text>;
  return (
    <Text>
      <Text
        style={styles.link}
        accessibilityRole="link"
        onPress={() => {
          Linking.openURL(href).catch(() => {
            setFailed(true);
          });
        }}
      >
        {phone}
      </Text>
      {failed ? <Text style={styles.error}> · לא ניתן לחייג מהמכשיר הזה</Text> : null}
    </Text>
  );
}

const styles = StyleSheet.create({
  link: { color: palette.blueDeep, textDecorationLine: 'underline' },
  error: { color: palette.errText },
});
