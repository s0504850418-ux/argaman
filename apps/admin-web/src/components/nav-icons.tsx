import type { LucideIcon } from 'lucide-react';
import {
  Bell,
  CreditCard,
  HardHat,
  House,
  Settings,
  TrendingUp,
  Users,
  Wrench,
} from 'lucide-react';

import type { NavCategoryKey } from '@argaman/client-core';

/**
 * One icon per menu category, for both shells. Icons are lucide, never
 * emoji (owner instruction, 2026-09-28, item 5): the category *names* come
 * from client-core, and the emoji that used to prefix them stays out of the
 * interface.
 */
export const CATEGORY_ICONS: Readonly<Record<NavCategoryKey, LucideIcon>> = {
  home: House,
  notifications: Bell,
  customers: Users,
  sales: TrendingUp,
  work: Wrench,
  finance: CreditCard,
  team: HardHat,
  system: Settings,
};

export function CategoryIcon({ category }: { category: NavCategoryKey }) {
  const Icon = CATEGORY_ICONS[category];
  return <Icon aria-hidden="true" size={17} strokeWidth={2} />;
}
