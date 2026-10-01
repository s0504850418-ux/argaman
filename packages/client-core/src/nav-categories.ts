/**
 * The categories every menu is organised by (owner instruction, 2026-09-27,
 * evening; order and the standalone "התראות" fixed by the owner in the fix
 * run of 2026-10-01, findings 5 and 9): the web's staff and portal sidebars,
 * and the phone's staff, field and portal surfaces. One list, so the order
 * and the names cannot drift between a browser and a phone.
 *
 * A category organises; it grants nothing. Which items a role is offered is
 * still decided item by item, exactly as it was before the menus were
 * grouped, and a category with nothing in it for a role is not shown to that
 * role — the office, a technician and a customer are offered the items they
 * already had, under these headings, and nothing more.
 */

export const NAV_CATEGORY_KEYS = [
  'home',
  'notifications',
  'work',
  'sales',
  'customers',
  'finance',
  'team',
  'system',
] as const;

export type NavCategoryKey = (typeof NAV_CATEGORY_KEYS)[number];

export interface NavCategory {
  key: NavCategoryKey;
  /** The name alone, for a page heading. */
  name: string;
  /**
   * The menu heading. Identical to `name` since the design round (owner
   * instruction, 2026-09-28, item 5): a menu draws its category's lucide
   * icon beside the name, and no emoji appears anywhere in the interface.
   * The emoji marks the owner's original list carried were dropped then.
   */
  label: string;
}

export const NAV_CATEGORIES: readonly NavCategory[] = [
  { key: 'home', name: 'הבית', label: 'הבית' },
  // Not a heading with children: every menu renders this category's one item
  // as a main row of its own (fix run 2026-10-01, finding 5).
  { key: 'notifications', name: 'התראות', label: 'התראות' },
  { key: 'work', name: 'עבודה', label: 'עבודה' },
  { key: 'sales', name: 'מכירות', label: 'מכירות' },
  { key: 'customers', name: 'לקוחות', label: 'לקוחות' },
  { key: 'finance', name: 'כספים', label: 'כספים' },
  { key: 'team', name: 'צוות', label: 'צוות' },
  { key: 'system', name: 'מערכת', label: 'מערכת' },
];

export function isNavCategoryKey(value: string): value is NavCategoryKey {
  return (NAV_CATEGORY_KEYS as readonly string[]).includes(value);
}

export function navCategory(key: NavCategoryKey): NavCategory {
  // Every key is in the list; the fallback only satisfies the index type.
  return NAV_CATEGORIES.find((category) => category.key === key) ?? NAV_CATEGORIES[0]!;
}

/** Anything a menu lists: it names the category it belongs under. */
export interface CategorisedItem {
  category: NavCategoryKey;
}

export interface NavSection<TItem> {
  category: NavCategory;
  items: TItem[];
}

/**
 * Items grouped under their categories, in the categories' fixed order and in
 * the items' own order within each; a category with no items is left out.
 *
 * The caller filters first — by role, by account owner — so a category that
 * a role has nothing in never reaches the screen as an empty heading.
 */
export function groupByCategory<TItem extends CategorisedItem>(
  items: readonly TItem[],
): NavSection<TItem>[] {
  return NAV_CATEGORIES.map((category) => ({
    category,
    items: items.filter((item) => item.category === category.key),
  })).filter((section) => section.items.length > 0);
}
