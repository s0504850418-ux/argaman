import logo from '../../assets/argaman-logo.png';
import { useEffect, useRef, useState } from 'react';
import { Animated, Image, Text, View } from 'react-native';

import { nativeFonts, palette, radii } from '@argaman/design-tokens';
import { useUiProfile } from '@argaman/mobile-core';

import { publicEnv } from '@/lib/env';

/**
 * The waiting screen (Splash.html): the logo on the warm ground, a thin
 * moving bar, a sentence, and the version at the foot. It stands wherever
 * the application is thinking for longer than a moment — never a bare
 * spinner (owner instruction, 2026-09-28, item 8).
 *
 * `delayMs` keeps it invisible for the first 600ms, so a fast answer never
 * flashes a splash; the root's session restore passes 0, because the native
 * splash was up until a beat ago and a blank frame would blink.
 */

export function BrandedLoading({
  label = 'טוען את היום שלך…',
  delayMs = 0,
}: {
  label?: string;
  delayMs?: number;
}) {
  const profile = useUiProfile();
  const [visible, setVisible] = useState(delayMs === 0);
  const progress = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (delayMs === 0) return;
    const timer = setTimeout(() => {
      setVisible(true);
    }, delayMs);
    return () => {
      clearTimeout(timer);
    };
  }, [delayMs]);

  useEffect(() => {
    if (!visible) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(progress, { toValue: 1, duration: 1100, useNativeDriver: false }),
        Animated.timing(progress, { toValue: 0, duration: 0, useNativeDriver: false }),
      ]),
    );
    loop.start();
    return () => {
      loop.stop();
    };
  }, [visible, progress]);

  if (!visible) return <View style={{ flex: 1, backgroundColor: palette.base }} />;

  const env = publicEnv();
  // Production says nothing; any other environment names itself.
  const environment =
    env.EXPO_PUBLIC_ARGAMAN_ENV === 'production'
      ? ''
      : env.EXPO_PUBLIC_ARGAMAN_ENV === 'staging'
        ? 'Staging'
        : env.EXPO_PUBLIC_ARGAMAN_ENV;

  return (
    <View
      style={{
        flex: 1,
        backgroundColor: palette.base,
        alignItems: 'center',
        justifyContent: 'center',
        gap: 32,
      }}
    >
      <Image
        source={logo}
        accessibilityLabel="ארגמן"
        style={{ width: 236, height: 204, resizeMode: 'contain' }}
      />
      <View style={{ alignItems: 'center', gap: 14 }}>
        <View
          style={{
            width: 160,
            height: 6,
            borderRadius: radii.pill,
            backgroundColor: palette.tint,
            overflow: 'hidden',
          }}
        >
          <Animated.View
            style={{
              height: 6,
              borderRadius: radii.pill,
              backgroundColor: palette.blue,
              width: progress.interpolate({
                inputRange: [0, 1],
                outputRange: ['8%', '100%'],
              }),
            }}
          />
        </View>
        <Text
          style={{
            fontSize: profile.text.help,
            fontFamily: nativeFonts.heading.medium,
            color: palette.muted,
          }}
        >
          {label}
        </Text>
      </View>
      <Text
        style={{
          position: 'absolute',
          bottom: 36,
          fontSize: profile.text.caption,
          fontFamily: nativeFonts.body.regular,
          color: palette.placeholder,
        }}
      >
        {environment === '' ? 'גרסה 0.1.0' : `גרסה 0.1.0 · ${environment}`}
      </Text>
    </View>
  );
}
