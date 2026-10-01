import { Text, View } from 'react-native';

import { fieldProfile, nativeFonts, palette, radii } from '@argaman/design-tokens';
import { formatIsoDateLong } from '@argaman/mobile-core';
import { hebrewCount } from '@argaman/shared-types';

/**
 * A day's bar on a visits board (fix run 2026-10-01, finding 16): a tinted
 * band — today says "היום" — with the day's visit count, so one day ends
 * and the next begins at a glance. Tokens only; the visit rows beneath it
 * are untouched.
 */
export function DayHeading({
  date,
  count,
  today,
}: {
  date: string;
  count: number;
  /** The business day, so "today" is Jerusalem's, not the device's guess. */
  today: string;
}) {
  const T = fieldProfile.text;
  return (
    <View
      style={{
        backgroundColor: palette.sky,
        borderRadius: radii.md,
        paddingHorizontal: 12,
        paddingVertical: 8,
        marginTop: 8,
      }}
    >
      <Text
        accessibilityRole="header"
        style={{
          fontSize: T.cardTitle,
          fontFamily: nativeFonts.heading.bold,
          color: palette.blueDeep,
          textAlign: 'right',
        }}
      >
        {date === today ? `היום · ${formatIsoDateLong(date)}` : formatIsoDateLong(date)}
        <Text
          style={{ fontSize: T.help, fontFamily: nativeFonts.body.regular, color: palette.muted }}
        >{` · ${hebrewCount(count, 'ביקור אחד', 'ביקורים')}`}</Text>
      </Text>
    </View>
  );
}
