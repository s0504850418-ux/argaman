import logo from '../../assets/argaman-logo.png';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { Image, Platform, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronRight, Eye, EyeOff, Menu } from 'lucide-react-native';

import { useRouter } from 'expo-router';

import { setShowDemoData } from '@argaman/api-client';
import { nativeFonts, palette, radii } from '@argaman/design-tokens';
import { CUSTOMER_USER_ROLE_LABELS, EMPLOYEE_ROLE_LABELS, labelFor } from '@argaman/shared-types';
import { useSession, useUiProfile } from '@argaman/mobile-core';

import { useSideMenu } from '@/components/side-menu';
import type { MenuSurface } from '@/lib/navigation';

// The layouts keep importing the provider from here; the context itself
// moved beside the drawer that wears the count (round 2c item 13).
export { UnreadProvider, useUnread } from '@/components/unread';

/**
 * The one header every screen carries (owner instruction, 2026-09-28, item
 * 6, amended round 2c item 13): the menu bars on the right — RTL start — the
 * logo or the screen's name in the centre, and the demonstration-data eye
 * for any actor whose identity carries the switch. The bell is gone: the
 * unread count lives on the drawer's "התראות" row, and every surface's menu
 * carries that row — the field surface included, whose inbox screen is
 * `/field/notifications`.
 *
 * The app ships as an Android APK, where the phone's own back is the way
 * back; the header's back arrow renders only on iOS, the one target
 * (app.json) with no system back button.
 *
 * The field surface wears the dark blue of the technician's day
 * (TechDay.html); the staff and portal surfaces stay on the warm cream
 * ground (Portal.html). No bottom navigation exists anywhere.
 */

/**
 * What the navigator hands a custom header. Typed structurally rather than
 * imported from @react-navigation/native-stack, which this app does not
 * declare — expo-router owns that dependency.
 */
export interface SurfaceHeaderProps {
  route: { name: string };
  options: { title?: string };
  /** Present when there is a screen to go back to. */
  back?: unknown;
  navigation: { goBack: () => void };
}

/** The 44px icon target of the header, light or dark to match the surface. */
function HeaderButton({
  label,
  onPress,
  dark,
  children,
}: {
  label: string;
  onPress: () => void;
  dark: boolean;
  children: ReactNode;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={{
        width: 44,
        height: 44,
        borderRadius: radii.md,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: dark ? palette.blueDeep : palette.white,
        ...(dark ? {} : { borderWidth: 1.5, borderColor: palette.sand }),
      }}
    >
      {children}
    </Pressable>
  );
}

/**
 * The demonstration-data switch, in the header for every actor whose
 * identity carries it (round 2c item 13: one pattern — the owner and the
 * office alike; the office's body switch left its home screen). The setting
 * itself is unchanged: the server keeps it, and profile-screen's settings
 * switch stays.
 */
function DemoToggle({ dark }: { dark: boolean }) {
  const { api, actor, reloadActor } = useSession();
  const [busy, setBusy] = useState(false);
  const employee = actor?.actor_type === 'employee' ? actor : null;
  if (employee?.show_demo_data === undefined) return null;
  const showing = employee.show_demo_data;
  const iconColor = dark ? palette.white : palette.blueDeep;

  return (
    <HeaderButton
      label={showing ? 'הסתר נתוני הדגמה' : 'הצג נתוני הדגמה'}
      dark={dark}
      onPress={() => {
        if (busy) return;
        setBusy(true);
        setShowDemoData(api, !showing)
          .then(() => {
            reloadActor();
          })
          .catch(() => undefined)
          .finally(() => {
            setBusy(false);
          });
      }}
    >
      {showing ? <Eye color={iconColor} size={20} /> : <EyeOff color={iconColor} size={20} />}
    </HeaderButton>
  );
}

export function AppHeader({ surface, props }: { surface: MenuSurface; props: SurfaceHeaderProps }) {
  const insets = useSafeAreaInsets();
  const { open } = useSideMenu();
  const profile = useUiProfile();

  const dark = surface === 'field';
  const isHome = props.route.name === 'index';
  const title = typeof props.options.title === 'string' ? props.options.title : '';
  const iconColor = dark ? palette.white : palette.blueDeep;
  const canGoBack = props.back !== undefined;

  return (
    <>
      <View
        style={{
          paddingTop: insets.top + 6,
          paddingBottom: 10,
          paddingHorizontal: 12,
          backgroundColor: dark ? palette.bluePress : palette.base,
          borderBottomWidth: dark ? 0 : 1,
          borderBottomColor: palette.sand,
          flexDirection: 'row-reverse',
          alignItems: 'center',
          gap: 8,
        }}
      >
        <HeaderButton label="תפריט" onPress={open} dark={dark}>
          <Menu color={iconColor} size={24} />
        </HeaderButton>

        {/* Android relies on the phone's own back; only iOS has none. */}
        {Platform.OS === 'ios' && canGoBack && !isHome ? (
          <HeaderButton
            label="חזרה"
            dark={dark}
            onPress={() => {
              props.navigation.goBack();
            }}
          >
            <ChevronRight color={iconColor} size={24} />
          </HeaderButton>
        ) : null}

        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          {isHome ? (
            <Image
              source={logo}
              accessibilityLabel="ארגמן"
              style={{
                height: 38,
                width: 110,
                resizeMode: 'contain',
                ...(dark
                  ? {
                      backgroundColor: palette.white,
                      borderRadius: radii.sm + 2,
                      paddingHorizontal: 6,
                    }
                  : {}),
              }}
            />
          ) : (
            <Text
              numberOfLines={1}
              style={{
                fontSize: profile.text.cardTitle,
                fontFamily: nativeFonts.heading.bold,
                color: dark ? palette.white : palette.ink,
              }}
            >
              {title}
            </Text>
          )}
        </View>

        <DemoToggle dark={dark} />
      </View>
      <DisplayModeStrip />
    </>
  );
}

/**
 * Display mode's constant mark (finding 20): under the header on every
 * screen of every surface - who is displayed, and the one-press way back,
 * with no sign-out and no second sign-in. Nothing at all when the mode is
 * off.
 */
function DisplayModeStrip() {
  const { displayAs, stopDisplayAs } = useSession();
  const router = useRouter();
  const profile = useUiProfile();
  if (displayAs === null) return null;
  const roleLabel = labelFor(
    displayAs.user_type === 'employee' ? EMPLOYEE_ROLE_LABELS : CUSTOMER_USER_ROLE_LABELS,
    displayAs.role,
  );
  return (
    <View
      style={{
        flexDirection: 'row-reverse',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        paddingHorizontal: 12,
        paddingVertical: 6,
        backgroundColor: palette.sky,
        borderBottomWidth: 1,
        borderBottomColor: palette.skyBorder,
      }}
    >
      <Text
        numberOfLines={1}
        style={{
          flexShrink: 1,
          fontSize: profile.text.help,
          fontFamily: nativeFonts.body.semibold,
          color: palette.blueDeep,
        }}
      >
        {`מצב הצגה: ${displayAs.full_name} · ${roleLabel}`}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="חזרה לבעלים"
        onPress={() => {
          void stopDisplayAs().finally(() => {
            router.replace('/staff');
          });
        }}
      >
        <Text
          style={{
            fontSize: profile.text.help,
            fontFamily: nativeFonts.body.semibold,
            color: palette.blueDeep,
            textDecorationLine: 'underline',
          }}
        >
          חזרה לבעלים
        </Text>
      </Pressable>
    </View>
  );
}
