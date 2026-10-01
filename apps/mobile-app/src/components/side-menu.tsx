import logo from '../../assets/argaman-logo.png';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Image, Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { usePathname, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { LucideIcon } from 'lucide-react-native';
import {
  Bell,
  ChevronDown,
  ChevronUp,
  CreditCard,
  HardHat,
  House,
  LogOut,
  Settings,
  TrendingUp,
  UserRound,
  Users,
  Wrench,
  X,
} from 'lucide-react-native';

import { listSos } from '@argaman/api-client';
import { isAccountOwner } from '@argaman/client-core';
import type { NavCategoryKey, NavSection } from '@argaman/client-core';
import { nativeFonts, palette, radii } from '@argaman/design-tokens';
import { Button, ConfirmDialog, SearchField, useSession, useUiProfile } from '@argaman/mobile-core';

import { useUnread } from '@/components/unread';
import { useOffline } from '@/lib/offline';
import {
  OWNER_SEARCH,
  activeCategory,
  fieldMenu,
  inboxHref,
  portalMenuFor,
  staffMenuFor,
  surfaceHome,
} from '@/lib/navigation';
import type { MenuItem, MenuSurface } from '@/lib/navigation';

/**
 * The side menu (owner instruction, 2026-09-28, item 7; round 2c item 14):
 * "בית" first, then — for the owner and the office — the search box, then
 * the seven categories as a grouped list, closed by default, the current
 * screen's category open. At the end of the same scroll, apart: the profile
 * and the way out. The unsent-work row is a menu item under "מערכת", once
 * per role — never a second, hard-coded copy at the foot, and never offered
 * to the office, whose role the staff reconciliation screen refuses.
 *
 * The unread count sits on the "התראות" row (the header's bell is gone,
 * round 2c item 13) and is re-read whenever the drawer opens.
 *
 * A modal panel rather than a navigation drawer, because it asks for no new
 * native dependency: the same lists in `lib/navigation.ts` feed it, the
 * category hubs and the tests.
 */

const CATEGORY_ICONS: Readonly<Record<NavCategoryKey, LucideIcon>> = {
  home: House,
  notifications: Bell,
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
  const pathname = usePathname();
  const { actor, signOut, signOutEverywhere } = useSession();
  const offline = useOffline();
  const profile = useUiProfile();
  const { unread, refresh } = useUnread();
  const { api } = useSession();
  // The red dot (finding 8, 2026-10-01): an open emergency, re-read when
  // the drawer opens, like the unread count. A refusal or no signal simply
  // shows no dot.
  const [hasOpenSos, setHasOpenSos] = useState(false);
  const text = profile.text;

  const employee = actor?.actor_type === 'employee' ? actor : null;
  const role = employee?.role ?? null;
  // The technician's whole menu is flat rows — no category headings (fix run
  // 2026-10-01, finding 6). A senior technician on the same surface keeps
  // the grouped menu, like every other role.
  const flatMenu = surface === 'field' && role === 'technician';

  const sections: readonly NavSection<MenuItem>[] =
    surface === 'field'
      ? fieldMenu()
      : surface === 'portal'
        ? portalMenuFor(isAccountOwner(actor))
        : staffMenuFor(role);

  // Closed by default; the category the current screen sits under opens by
  // itself each time the drawer opens, and a heading press toggles its own.
  const [openKeys, setOpenKeys] = useState<readonly NavCategoryKey[]>([]);
  useEffect(() => {
    if (!shown) return;
    const active = activeCategory(sections, pathname);
    setOpenKeys(active === null ? [] : [active]);
    // The drawer just opened: the count on "התראות" should be today's.
    refresh();
    listSos(api, { open_only: true })
      .then((page) => {
        setHasOpenSos(page.items.length > 0);
      })
      .catch(() => {
        setHasOpenSos(false);
      });
    // The menu lists are pure functions of the role; re-running on `shown`
    // and the path is exactly the "auto-open the active category" rule.
  }, [shown, pathname, refresh]);

  const toggle = (key: NavCategoryKey) => {
    setOpenKeys((current) =>
      current.includes(key) ? current.filter((it) => it !== key) : [...current, key],
    );
  };

  const go = (href: string) => {
    close();
    router.push(href);
  };

  // The drawer's search (owner and office only): typing and submitting opens
  // the search screen with the term. Finding a site by its CUSTOMER'S name
  // depends on the server's GET /search matching customers — the screen
  // already opens site cards from its site rows.
  const [query, setQuery] = useState('');
  const withSearch = surface === 'staff' && (role === 'owner_admin' || role === 'office_staff');
  const submitSearch = () => {
    const term = query.trim();
    if (term === '') return;
    setQuery('');
    go(`${OWNER_SEARCH.href}?q=${encodeURIComponent(term)}`);
  };

  const [confirmingSignOut, setConfirmingSignOut] = useState(false);
  const unsent = offline.summary.pendingChanges + offline.summary.pendingPhotos;

  const confirmSignOut = () => {
    close();
    setConfirmingSignOut(true);
  };

  const inbox = inboxHref(surface);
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

            {/* One scroll: home, search, the categories, and at its end —
                apart, under a line — the profile and the way out. */}
            <ScrollView contentContainerStyle={{ paddingVertical: 8 }}>
              <MenuRow
                label="בית"
                icon={House}
                emphasis
                onPress={() => {
                  go(surfaceHome(surface));
                }}
              />

              {withSearch ? (
                <View style={{ paddingHorizontal: 14, paddingVertical: 6 }}>
                  <SearchField
                    value={query}
                    onChangeText={setQuery}
                    onSubmitEditing={submitSearch}
                  />
                </View>
              ) : null}

              {sections.map((section) => {
                const Icon = CATEGORY_ICONS[section.category.key];
                const openNow = openKeys.includes(section.category.key);
                // "התראות" is a main row of its own, never a heading with
                // children (finding 5); the technician's menu is all main
                // rows (finding 6).
                if (flatMenu || section.category.key === 'notifications') {
                  return (
                    <View key={section.category.key}>
                      {section.items.map((item) => (
                        <Pressable
                          key={item.href}
                          accessibilityRole="button"
                          onPress={() => {
                            go(item.href);
                          }}
                          style={({ pressed }) => ({
                            minHeight: 48,
                            flexDirection: 'row-reverse',
                            alignItems: 'center',
                            gap: 10,
                            paddingHorizontal: 18,
                            backgroundColor: pressed ? palette.sky : palette.white,
                          })}
                        >
                          <Icon color={palette.muted} size={19} />
                          <Text
                            style={{
                              ...rowFont,
                              textAlign: 'right',
                              color: item.tone === 'danger' ? palette.errText : palette.body,
                            }}
                          >
                            {item.label}
                          </Text>
                          {hasOpenSos && item.href.endsWith('/sos') ? (
                            <View
                              accessibilityLabel="קריאת חירום פתוחה"
                              style={{
                                width: 10,
                                height: 10,
                                borderRadius: radii.pill,
                                backgroundColor: palette.errText,
                              }}
                            />
                          ) : null}
                          {item.href === inbox && unread > 0 ? (
                            <View
                              style={{
                                minWidth: 20,
                                height: 20,
                                borderRadius: radii.pill,
                                backgroundColor: palette.blue,
                                alignItems: 'center',
                                justifyContent: 'center',
                                paddingHorizontal: 5,
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: text.caption,
                                  fontFamily: nativeFonts.heading.bold,
                                  color: palette.white,
                                }}
                              >
                                {unread > 99 ? '99+' : String(unread)}
                              </Text>
                            </View>
                          ) : null}
                        </Pressable>
                      ))}
                    </View>
                  );
                }
                return (
                  <View key={section.category.key} style={{ marginTop: 8 }}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ expanded: openNow }}
                      onPress={() => {
                        toggle(section.category.key);
                      }}
                      style={({ pressed }) => ({
                        flexDirection: 'row-reverse',
                        alignItems: 'center',
                        gap: 8,
                        minHeight: 44,
                        paddingHorizontal: 18,
                        backgroundColor: pressed ? palette.sky : palette.white,
                      })}
                    >
                      <Icon color={palette.muted} size={16} />
                      <Text
                        style={{
                          flex: 1,
                          fontSize: text.help,
                          fontFamily: nativeFonts.heading.bold,
                          color: palette.muted,
                          textAlign: 'right',
                        }}
                      >
                        {section.category.name}
                      </Text>
                      {openNow ? (
                        <ChevronUp color={palette.muted} size={16} />
                      ) : (
                        <ChevronDown color={palette.muted} size={16} />
                      )}
                    </Pressable>
                    {openNow
                      ? section.items.map((item) => (
                          <Pressable
                            key={item.href}
                            accessibilityRole="button"
                            onPress={() => {
                              go(item.href);
                            }}
                            style={({ pressed }) => ({
                              minHeight: 46,
                              flexDirection: 'row-reverse',
                              alignItems: 'center',
                              gap: 8,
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
                            {hasOpenSos && item.href.endsWith('/sos') ? (
                              <View
                                accessibilityLabel="קריאת חירום פתוחה"
                                style={{
                                  width: 10,
                                  height: 10,
                                  borderRadius: radii.pill,
                                  backgroundColor: palette.errText,
                                }}
                              />
                            ) : null}
                            {/* The unread count rides on the inbox row — never
                                a badge on the hamburger (round 2c item 13). */}
                            {item.href === inbox && unread > 0 ? (
                              <View
                                style={{
                                  minWidth: 20,
                                  height: 20,
                                  borderRadius: radii.pill,
                                  backgroundColor: palette.blue,
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  paddingHorizontal: 5,
                                }}
                              >
                                <Text
                                  style={{
                                    fontSize: text.caption,
                                    fontFamily: nativeFonts.heading.bold,
                                    color: palette.white,
                                  }}
                                >
                                  {unread > 99 ? '99+' : String(unread)}
                                </Text>
                              </View>
                            ) : null}
                          </Pressable>
                        ))
                      : null}
                  </View>
                );
              })}

              <View
                style={{
                  borderTopWidth: 1,
                  borderTopColor: palette.line,
                  marginTop: 12,
                  paddingTop: 6,
                }}
              >
                <MenuRow
                  label="פרופיל"
                  icon={UserRound}
                  onPress={() => {
                    go(`/${surface}/profile`);
                  }}
                />
                <MenuRow label="יציאה" icon={LogOut} onPress={confirmSignOut} />
              </View>
            </ScrollView>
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
        {/* Each way out explained in one line (finding 13, 2026-10-01). */}
        <Text
          style={{
            fontSize: text.caption,
            fontFamily: nativeFonts.body.regular,
            color: palette.muted,
            textAlign: 'right',
            lineHeight: 17,
          }}
        >
          יציאה — מהמכשיר הזה בלבד.
        </Text>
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
        <Text
          style={{
            fontSize: text.caption,
            fontFamily: nativeFonts.body.regular,
            color: palette.muted,
            textAlign: 'right',
            lineHeight: 17,
          }}
        >
          יציאה מכל המכשירים — ניתוק החשבון מכל מכשיר אחר שמחובר אליו, למשל אם הטלפון אבד.
        </Text>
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
