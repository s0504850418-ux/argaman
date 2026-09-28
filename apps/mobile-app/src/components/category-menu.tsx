import { Fragment } from 'react';
import type { ReactNode } from 'react';
import { Stack, useRouter } from 'expo-router';
import { Pressable, ScrollView, StyleSheet } from 'react-native';

import { navCategory, isNavCategoryKey } from '@argaman/client-core';
import type { NavSection } from '@argaman/client-core';
import { Button, Note, SectionTitle } from '@argaman/mobile-core';

import { categoryHref, menuSection, surfaceHome } from '@/lib/navigation';
import type { MenuItem, MenuSurface } from '@/lib/navigation';

import { palette } from '@argaman/design-tokens';
/**
 * A home screen's block of buttons, under the category headings (owner
 * instruction, 2026-09-27, evening).
 *
 * The same `SectionTitle` and `Button` the block was made of, and nothing
 * around them: the sections are laid straight into the screen's own column,
 * so the spacing between a heading and its buttons is the spacing the screen
 * already had between buttons. Each heading opens its category's hub.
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
   * Shown instead of an item's button while it is not ready, by href: the
   * office's inbox shows its loading and its failure where its button will be,
   * as it did before the menu was grouped. Null or absent is the button.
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
          <MenuButtons items={section.items} labels={labels} inPlaceOf={inPlaceOf} />
        </Fragment>
      ))}
    </>
  );
}

/** The buttons of one section, each with the tone it had. */
function MenuButtons({
  items,
  labels = {},
  inPlaceOf = {},
}: {
  items: readonly MenuItem[];
  labels?: Readonly<Record<string, string>>;
  inPlaceOf?: Readonly<Record<string, ReactNode>>;
}) {
  const router = useRouter();

  return (
    <>
      {items.map((item) => (
        <Fragment key={item.href}>
          {inPlaceOf[item.href] ?? (
            <Button
              label={labels[item.href] ?? item.label}
              tone={item.tone ?? 'secondary'}
              onPress={() => router.push(item.href)}
            />
          )}
        </Fragment>
      ))}
    </>
  );
}

/**
 * A category's hub: the buttons the role already has in that category, the
 * same buttons as on the home screen, and nothing new. The title is the
 * category's name. A key that is not a category, or a category with nothing
 * in it for this role, says so and offers the way home.
 *
 * The hub reads nothing, so the inbox button here carries its name without
 * the unread count; the count is on the home screen, which reads it.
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
        <MenuButtons items={section.items} />
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
});
