import logo from '../../assets/argaman-logo.png';
import { Image, Pressable, Text, View } from 'react-native';
import { CircleCheck } from 'lucide-react-native';

import { nativeFonts, palette, radii } from '@argaman/design-tokens';
import { Button, formatLocalTime, useUiProfile } from '@argaman/mobile-core';

/**
 * The branded full-screen thank-you after a visit is closed from the day card
 * (round 2b item 1, 2026-09-29; visual template: branded-loading.tsx).
 *
 * The logo on the warm ground, a large green check, "תודה! הביקור הושלם", and
 * beneath it what comes next: the day's next remaining visit — site and hour,
 * pressable, so one touch puts it in front — or the sentence that the day is
 * done. Dismissing returns to the day screen, where the closed visit now sits
 * under "בוצעו".
 */

export interface NextVisitPreview {
  id: string;
  siteName: string;
  /** `HH:MM:SS` as the day payload carries it. */
  startTime: string;
}

export function VisitSuccess({
  next,
  onNext,
  onClose,
}: {
  next: NextVisitPreview | null;
  onNext: () => void;
  onClose: () => void;
}) {
  const profile = useUiProfile();
  const text = profile.text;
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: palette.base,
        alignItems: 'center',
        justifyContent: 'center',
        padding: profile.space.screenPadding,
        gap: 24,
      }}
    >
      <Image
        source={logo}
        accessibilityLabel="ארגמן"
        style={{ width: 177, height: 153, resizeMode: 'contain' }}
      />
      <CircleCheck color={palette.successText} size={72} />
      <Text
        style={{
          fontSize: text.screenTitle,
          fontFamily: nativeFonts.heading.extrabold,
          color: palette.ink,
          textAlign: 'center',
        }}
      >
        תודה! הביקור הושלם
      </Text>

      <View style={{ alignSelf: 'stretch', gap: 10 }}>
        <Text
          style={{
            fontSize: text.label,
            fontFamily: nativeFonts.heading.bold,
            color: palette.muted,
            textAlign: 'right',
          }}
        >
          מה הבא
        </Text>
        {next === null ? (
          <Text
            style={{
              fontSize: text.cardTitle,
              fontFamily: nativeFonts.heading.bold,
              color: palette.successText,
              textAlign: 'right',
            }}
          >
            סיימת להיום
          </Text>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`המשך לביקור הבא: ${next.siteName} בשעה ${formatLocalTime(next.startTime)}`}
            onPress={onNext}
            style={({ pressed }) => ({
              borderRadius: radii.lg,
              borderWidth: 1,
              borderColor: palette.line,
              backgroundColor: palette.white,
              padding: profile.space.cardPadding,
              flexDirection: 'row-reverse',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              minHeight: profile.control.buttonLg,
              opacity: pressed ? 0.85 : 1,
            })}
          >
            <Text
              numberOfLines={1}
              style={{
                flex: 1,
                fontSize: text.cardTitle,
                fontFamily: nativeFonts.heading.bold,
                color: palette.ink,
                textAlign: 'right',
              }}
            >
              {next.siteName}
            </Text>
            <Text
              style={{
                fontSize: text.cardTitle,
                fontFamily: nativeFonts.heading.extrabold,
                color: palette.blueDeep,
              }}
            >
              {formatLocalTime(next.startTime)}
            </Text>
          </Pressable>
        )}
      </View>

      <View style={{ alignSelf: 'stretch' }}>
        <Button label="חזרה ליום" tone="secondary" size="lg" onPress={onClose} />
      </View>
    </View>
  );
}
