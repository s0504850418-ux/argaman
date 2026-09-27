import { useLocalSearchParams } from 'expo-router';

import { isAccountOwner } from '@argaman/client-core';
import { useSession } from '@argaman/mobile-core';

import { CategoryHub } from '@/components/category-menu';
import { portalMenuFor } from '@/lib/navigation';

/**
 * A category's hub in the customer portal (owner instruction, 2026-09-27,
 * evening): where a heading of the home screen's menu leads.
 *
 * Whether the account owner is holding the phone is decided exactly as the
 * home decides it, so a site employee's hub for "כספים" says there is nothing
 * there rather than offering what the home keeps for the account owner.
 */
export default function PortalAreaScreen() {
  const { actor } = useSession();
  const { category } = useLocalSearchParams<{ category: string }>();
  const mayApprove = isAccountOwner(actor);

  return <CategoryHub surface="portal" sections={portalMenuFor(mayApprove)} category={category} />;
}
