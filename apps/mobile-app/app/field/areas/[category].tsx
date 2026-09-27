import { useLocalSearchParams } from 'expo-router';

import { CategoryHub } from '@/components/category-menu';
import { fieldMenu } from '@/lib/navigation';

/**
 * A category's hub on the field surface (owner instruction, 2026-09-27,
 * evening): where a heading under the day screen leads. A technician and a
 * senior technician have the same three buttons, so the hub asks nobody's
 * role. It reads nothing, and so it opens with no signal like the day screen.
 */
export default function FieldAreaScreen() {
  const { category } = useLocalSearchParams<{ category: string }>();

  return <CategoryHub surface="field" sections={fieldMenu()} category={category} />;
}
