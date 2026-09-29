import logo from '../../assets/argaman-logo.png';
import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Image, Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { LucideIcon } from 'lucide-react-native';
import {
  CreditCard,
  HardHat,
  House,
  LogOut,
  Search,
  Settings,
  TrendingUp,
  UserRound,
  Users,
  Wrench,
  X,
} from 'lucide-react-native';

import { isAccountOwner } from '@argaman/client-core';
import type { NavCategoryKey, NavSection } from '@argaman/client-core';
import { nativeFonts, palette, radii } from '@argaman/design-tokens';
import { Button, ConfirmDialog, useSession, useUiProfile } from '@argaman/mobile-core';

import { useOffline } from '@/lib/offline';
import {
  OWNER_SEARCH,
  fieldMenu,
  portalMenuFor,
  staffMenuFor,
  surfaceHome,
} from '@/lib/navigation';
import type { MenuItem, MenuSurface } from '@/lib/navigation';

/**
 * The side menu (owner instruction, 2026-09-28, item 7): "בית" first, then
 * the seven categories as a grouped list — a category heading, its screens
 * under it — filtered exactly as the menus always were, by role and by the
 * matrix. At the bottom, apart: the profile, unsynced work, and the way out.
 *
 * A modal panel rather than a navigation drawer, because it asks for no new
 * native dependency: the same lists in `lib/navigation.ts` feed it, the
 * category hubs and the tests.
 */

const CATEGORY_ICONS: Readonly<Record<NavCategoryKey, LucideIcon>> = {
  home: House,
  customers: Users,
  sales: TrendingUp,
  work: Wrench,
  finance: CreditCard,
  team: HardHat,
  system: Settings,
};

const SideMenuContext = createContext<{ open: () => void }>({ open: () => undefined });

export function useSideMenu() {
  return useContext(SideMenuContext);
}

/**
 * The unsent-work row, per surface; null hides it. The field's row opens the
 * queue of work still waiting to leave the phone; the staff's opens the
 * office's list of work that never sent and was handed over.
 */
function unsyncedRow(
  surface: MenuSurface,
  role: string | null,
): { href: string; label: string } | null {
  if (surface === 'field') return { href: '/field/sync', label: 'עבודה שממתינה לשליחה' };
  if (surface === 'staff' && (role === 'owner_admin' || role === 'office_staff')) {
    return { href: '/staff/reconciliation', label: 'עבודה שלא נשלחה' };
  }
  return null;
}

export function SideMenuProvider({
  surface,
  children,
}: {
  surface: MenuSurface;
  children: ReactNode;
}) {
  const [shown, setShown] = useState(false);
  const open = useCallback(() => {
    setShown(true);
  }, []);
  const close = useCallback(() => {
    setShown(false);
  }, []);
  const value = useMemo(() => ({ open }), [open]);

  return (
    <SideMenuContext.Provider value={value}>
      {children}
      <SideMenuPanel surface={surface} shown={shown} close={close} />
    </SideMenuContext.Provider>
  );
}

function SideMenuPanel({
  surface,
  shown,
  close,
}: {
  surface: MenuSurface;
  shown: boolean;
  close: () => void;
}) {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { actor, signOut, signOutEverywhere } = useSession();
  const offline = useOffline();
  const profile = useUiProfile();
  const text = profile.text;

  const employee = actor?.actor_type === 'employee' ? actor : null;
  const role = employee?.role ?? null;

  const sections: readonly NavSection<MenuItem>[] =
    surface === 'field'
      ? fieldMenu()
      : surface === 'portal'
        ? portalMenuFor(isAccountOwner(actor))
        : staffMenuFor(role);

  const go = (href: string) => {
    close();
    router.push(href);
  };

  const [confirmingSignOut, setConfirmingSignOut] = useState(false);
  const unsent = offline.summary.pendingChanges + offline.summary.pendingPhotos;

  const confirmSignOut = () => {
    close();
    setConfirmingSignOut(true);
  };

  const unsynced = unsyncedRow(surface, role);
  const rowFont = { fontSize: text.body, fontFamily: nativeFonts.heading.medium };

  return (
    <>
      <Modal visible={shown} transparent animationType="fade" onRequestClose={close}>
        <View style={{ flex: 1, flexDirection: 'row-reverse' }}>
          <View
            style={{
              width: 300,
              maxWidth: '85%',
              backgroundColor: palette.white,
              paddingTop: insets.top + 10,
              paddingBottom: insets.bottom + 12,
            }}
          >
            <View
              style={{
                flexDirection: 'row-reverse',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingHorizontal: 16,
                paddingBottom: 10,
                borderBottomWidth: 1,
                borderBottomColor: palette.line,
              }}
            >
              <Image
                source={logo}
                accessibilityLabel="ארגמן"
                style={{ height: 40, width: 120, resizeMode: 'contain' }}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="סגירת התפריט"
                onPress={close}
                style={{
                  width: 44,
                  height: 44,
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: radii.md,
                }}
              >
                <X color={palette.muted} size={22} />
              </Pressable>
            </View>

            <ScrollView contentContainerStyle={{ paddingVertical: 8 }}>
              <MenuRow
                label="בית"
                icon={House}
                emphasis
                onPress={() => {
                  go(surfaceHome(surface));
                }}
              />

              {surface === 'staff' && role === 'owner_admin' ? (
                <MenuRow
                  label={OWNER_SEARCH.label}
                  icon={Search}
                  onPress={() => {
                    go(OWNER_SEARCH.href);
                  }}
                />
              ) : null}

              {sections.map((section) => {
                const Icon = CATEGORY_ICONS[section.category.key];
                return (
                  <View key={section.category.key} style={{ marginTop: 10 }}>
                    <View
                      style={{
                        flexDirection: 'row-reverse',
                        alignItems: 'center',
                        gap: 8,
                        paddingHorizontal: 18,
                        paddingBottom: 4,
                      }}
                    >
                      <Icon color={palette.muted} size={16} />
                      <Text
                        style={{
                          fontSize: text.help,
                          fontFamily: nativeFonts.heading.bold,
                          color: palette.muted,
                        }}
                      >
                        {section.category.name}
                      </Text>
                    </View>
                    {section.items.map((item) => (
                      <Pressable
                        key={item.href}
                        accessibilityRole="button"
                        onPress={() => {
                          go(item.href);
                        }}
                        style={({ pressed }) => ({
                          minHeight: 46,
                          justifyContent: 'center',
                          paddingHorizontal: 18,
                          paddingStart: 42,
                          backgroundColor: pressed ? palette.sky : palette.white,
                        })}
                      >
                        <Text
                          style={{
                            ...rowFont,
                            textAlign: 'right',
                            color: item.tone === 'danger' ? palette.errText : palette.body,
                          }}
                        >
                          {item.label}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                );
              })}
            </ScrollView>

            <View style={{ borderTopWidth: 1, borderTopColor: palette.line, paddingTop: 6 }}>
              <MenuRow
                label="פרופיל"
                icon={UserRound}
                onPress={() => {
                  go(`/${surface}/profile`);
                }}
              />
              {unsynced === null ? null : (
                <MenuRow
                  label={unsynced.label}
                  icon={Wrench}
                  onPress={() => {
                    go(unsynced.href);
                  }}
                />
              )}
              <MenuRow label="יציאה" icon={LogOut} onPress={confirmSignOut} />
            </View>
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="סגירת התפריט"
            onPress={close}
            style={{ flex: 1, backgroundColor: palette.ink, opacity: 0.35 }}
          />
        </View>
      </Modal>

      {/* Outside the menu's modal: the menu closes first, and this window —
          the app's own, never the system's Alert (round 2b item 5) — asks.
          Each button names its act. */}
      <ConfirmDialog
        visible={confirmingSignOut}
        title="יציאה"
        message={
          unsent > 0
            ? `יש ${String(unsent)} פעולות שממתינות לשליחה. לצאת בכל זאת?`
            : 'לצאת מהחשבון?'
        }
        confirmLabel="יציאה"
        tone="danger"
        onConfirm={() => {
          setConfirmingSignOut(false);
          void signOut();
        }}
        onCancel={() => {
          setConfirmingSignOut(false);
        }}
      >
        {/* The answer to a lost phone: every session the account holds ends,
            so a device nobody can reach stops working at its next refresh. */}
        <Button
          label="יציאה מכל המכשירים"
          tone="danger"
          onPress={() => {
            setConfirmingSignOut(false);
            void signOutEverywhere();
          }}
        />
      </ConfirmDialog>
    </>
  );
}

function MenuRow({
  label,
  icon: Icon,
  onPress,
  emphasis = false,
}: {
  label: string;
  icon: LucideIcon;
  onPress: () => void;
  emphasis?: boolean;
}) {
  const profile = useUiProfile();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 48,
        flexDirection: 'row-reverse',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 18,
        backgroundColor: pressed ? palette.sky : palette.white,
      })}
    >
      <Icon color={emphasis ? palette.blueDeep : palette.muted} size={19} />
      <Text
        style={{
          fontSize: profile.text.body,
          fontFamily: emphasis ? nativeFonts.heading.bold : nativeFonts.heading.medium,
          color: emphasis ? palette.blueDeep : palette.body,
          textAlign: 'right',
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}
