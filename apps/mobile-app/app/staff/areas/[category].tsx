import { useLocalSearchParams } from 'expo-router';

import { useSession } from '@argaman/mobile-core';

import { CategoryHub } from '@/components/category-menu';
import { staffMenuFor } from '@/lib/navigation';

/**
 * A category's hub on the staff surface (owner instruction, 2026-09-27,
 * evening): where a heading of the home screen's menu leads.
 *
 * The owner and the office are told apart as the staff home tells them apart,
 * by the signed-in role, so each sees only the buttons their home already
 * offers in the category — the office's hub for "כספים" is its expenses
 * button, and its hub for "מכירות" says there is nothing there.
 */
export default function StaffAreaScreen() {
  const { actor } = useSession();
  const { category } = useLocalSearchParams<{ category: string }>();
  const employee = actor?.actor_type === 'employee' ? actor : null;

  return (
    <CategoryHub
      surface="staff"
      sections={staffMenuFor(employee?.role ?? null)}
      category={category}
    />
  );
}
