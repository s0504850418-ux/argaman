import { Fragment } from 'react';
import type { ReactNode } from 'react';
import { Stack, useRouter } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ChevronLeft } from 'lucide-react-native';

import { navCategory, isNavCategoryKey } from '@argaman/client-core';
import type { NavSection } from '@argaman/client-core';
import { Button, Note, SectionTitle, useUiProfile } from '@argaman/mobile-core';

import { categoryHref, menuSection, surfaceHome } from '@/lib/navigation';
import type { MenuItem, MenuSurface } from '@/lib/navigation';

import { nativeFonts, palette, radii } from '@argaman/design-tokens';
/**
 * A hub's block of nav rows, under the category headings (owner instruction,
 * 2026-09-27, evening; round 2c item 11): each item is a row — its name in
 * bold, one explanation line beneath, the chevron that promises a screen —
 * never a column of full-width buttons. An item whose list carries no
 * `description` shows its title alone.
 */
export function CategoryMenu({
  surface,
  sections,
  labels = {},
  inPlaceOf = {},
}: {
  surface: MenuSurface;
  sections: readonly NavSection<MenuItem>[];
  /** A label that changes with what the screen read, by href: the inbox's unread count. */
  labels?: Readonly<Record<string, string>>;
  /**
   * Shown instead of an item's row while it is not ready, by href: the
   * office's inbox shows its loading and its failure where its row will be.
   * Null or absent is the row.
   */
  inPlaceOf?: Readonly<Record<string, ReactNode>>;
}) {
  const router = useRouter();

  return (
    <>
      {sections.map((section) => (
        <Fragment key={section.category.key}>
          <Pressable
            accessibilityRole="link"
            onPress={() => router.push(categoryHref(surface, section.category.key))}
          >
            <SectionTitle>{section.category.label}</SectionTitle>
          </Pressable>
          <MenuRows items={section.items} labels={labels} inPlaceOf={inPlaceOf} />
        </Fragment>
      ))}
    </>
  );
}

/** One menu item as a nav row: title, the one-line explanation, the chevron. */
function MenuNavRow({ item, label }: { item: MenuItem; label?: string | undefined }) {
  const router = useRouter();
  const profile = useUiProfile();
  const danger = item.tone === 'danger';
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.push(item.href)}
      style={({ pressed }) => [
        styles.row,
        danger ? styles.rowDanger : null,
        pressed ? styles.pressed : null,
      ]}
    >
      <View style={styles.body}>
        <Text
          style={{
            fontSize: profile.text.body,
            fontFamily: nativeFonts.body.semibold,
            color: danger ? palette.errText : palette.ink,
            textAlign: 'right',
          }}
        >
          {label ?? item.label}
        </Text>
        {item.description === undefined ? null : (
          <Text
            style={{
              fontSize: profile.text.help,
              fontFamily: nativeFonts.body.regular,
              color: danger ? palette.errText : palette.muted,
              textAlign: 'right',
            }}
          >
            {item.description}
          </Text>
        )}
      </View>
      <ChevronLeft color={danger ? palette.errText : palette.placeholder} size={18} />
    </Pressable>
  );
}

/** The rows of one section, each with the tone it had. */
function MenuRows({
  items,
  labels = {},
  inPlaceOf = {},
}: {
  items: readonly MenuItem[];
  labels?: Readonly<Record<string, string>>;
  inPlaceOf?: Readonly<Record<string, ReactNode>>;
}) {
  return (
    <>
      {items.map((item) => (
        <Fragment key={item.href}>
          {inPlaceOf[item.href] ?? <MenuNavRow item={item} label={labels[item.href]} />}
        </Fragment>
      ))}
    </>
  );
}

/**
 * A category's hub: the screens the role already has in that category, the
 * same items as in the drawer, and nothing new. The title is the category's
 * name. A key that is not a category, or a category with nothing in it for
 * this role, says so and offers the way home.
 *
 * The hub reads nothing, so the inbox row here carries its name without
 * the unread count; the count is on the drawer's row, which reads it.
 */
export function CategoryHub({
  surface,
  sections,
  category,
}: {
  surface: MenuSurface;
  /** The role's whole menu on this surface; the hub picks its one section. */
  sections: readonly NavSection<MenuItem>[];
  category: string | undefined;
}) {
  const router = useRouter();
  const section = menuSection(sections, category);
  const title =
    category !== undefined && isNavCategoryKey(category) ? navCategory(category).name : null;

  return (
    <ScrollView contentContainerStyle={styles.content}>
      {title === null ? null : <Stack.Screen options={{ title }} />}
      {section === null ? (
        <>
          <Note>אין כאן מה להציג.</Note>
          <Button
            label="חזרה למסך הבית"
            tone="secondary"
            // Back down the stack to the home screen when it is there, rather
            // than a second home on top of this one; a deep link has none
            // below it, and then the hub is replaced by the home.
            onPress={() => router.dismissTo(surfaceHome(surface))}
          />
        </>
      ) : (
        <MenuRows items={section.items} />
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  row: {
    minHeight: 52,
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: palette.line,
    backgroundColor: palette.white,
  },
  rowDanger: { borderColor: palette.errBorder, backgroundColor: palette.errBg },
  body: { flex: 1, gap: 2 },
  pressed: { opacity: 0.85 },
});
