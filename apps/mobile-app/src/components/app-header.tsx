import logo from '../../assets/argaman-logo.png';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Image, Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Bell, ChevronRight, Eye, EyeOff, Menu } from 'lucide-react-native';

import { listNotifications, setShowDemoData } from '@argaman/api-client';
import { nativeFonts, palette, radii } from '@argaman/design-tokens';
import { useSession, useUiProfile } from '@argaman/mobile-core';

import { useSideMenu } from '@/components/side-menu';
import type { MenuSurface } from '@/lib/navigation';

/**
 * The one header every screen carries (owner instruction, 2026-09-28, item
 * 6): the menu bars on the right — RTL start — the logo or the screen's name
 * in the centre, the inbox bell with its unread badge on the left, and, for
 * the owner alone, the demonstration-data switch. A screen that is not the
 * surface's home shows the back arrow beside the menu.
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

/** Where the bell leads, per surface. */
const INBOX_PATH: Readonly<Record<MenuSurface, string>> = {
  staff: '/staff/notifications',
  field: '/field/notifications',
  portal: '/portal/notifications',
};

/*
 * The unread count, read once per surface mount and after the bell is
 * pressed, not per screen: the badge is a hint, not a live socket. The
 * field surface has no inbox screen; its bell is the sync state.
 */
const UnreadContext = createContext<{ unread: number; refresh: () => void }>({
  unread: 0,
  refresh: () => undefined,
});

export function UnreadProvider({ children }: { children: ReactNode }) {
  const { api, actor } = useSession();
  const [unread, setUnread] = useState(0);

  const refresh = useCallback(() => {
    if (actor === null) return;
    listNotifications(api, { limit: 1 })
      .then((result) => {
        setUnread(result.unread_count ?? 0);
      })
      .catch(() => {
        // A badge that cannot be read is a badge of nothing, not an error.
        setUnread(0);
      });
  }, [api, actor]);

  useEffect(refresh, [refresh]);

  const value = useMemo(() => ({ unread, refresh }), [unread, refresh]);
  return <UnreadContext.Provider value={value}>{children}</UnreadContext.Provider>;
}

export function useUnread() {
  return useContext(UnreadContext);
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

/** The owner's demonstration-data switch, in the header and nowhere hidden. */
function DemoToggle({ dark }: { dark: boolean }) {
  const { api, actor, reloadActor } = useSession();
  const [busy, setBusy] = useState(false);
  const employee = actor?.actor_type === 'employee' ? actor : null;
  if (employee?.role !== 'owner_admin' || employee.show_demo_data === undefined) return null;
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
  const router = useRouter();
  const { open } = useSideMenu();
  const { unread, refresh } = useUnread();
  const profile = useUiProfile();

  const dark = surface === 'field';
  const isHome = props.route.name === 'index';
  const title = typeof props.options.title === 'string' ? props.options.title : '';
  const iconColor = dark ? palette.white : palette.blueDeep;
  const canGoBack = props.back !== undefined;

  return (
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

      {canGoBack && !isHome ? (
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

      <HeaderButton
        label={unread > 0 ? `הודעות, ${String(unread)} חדשות` : 'הודעות'}
        dark={dark}
        onPress={() => {
          refresh();
          router.push(INBOX_PATH[surface]);
        }}
      >
        <Bell color={iconColor} size={21} />
        {unread > 0 ? (
          <View
            style={{
              position: 'absolute',
              top: 5,
              left: 5,
              minWidth: 17,
              height: 17,
              borderRadius: radii.pill,
              backgroundColor: dark ? palette.gold : palette.blue,
              alignItems: 'center',
              justifyContent: 'center',
              paddingHorizontal: 4,
            }}
          >
            <Text
              style={{
                fontSize: profile.text.caption - 2,
                fontFamily: nativeFonts.heading.bold,
                color: dark ? palette.bluePress : palette.white,
              }}
            >
              {unread > 99 ? '99+' : String(unread)}
            </Text>
          </View>
        ) : null}
      </HeaderButton>
    </View>
  );
}
