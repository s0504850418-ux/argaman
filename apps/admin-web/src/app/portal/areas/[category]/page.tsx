import { notFound, redirect } from 'next/navigation';

import { isAccountOwner, isNavCategoryKey, navCategory } from '@argaman/client-core';

import { Card, CardGrid, PageHeader, RowLink } from '@/components/ui';
import { currentActor } from '@/lib/actor';
import { portalNavigationFor } from '@/lib/portal-navigation';

export const dynamic = 'force-dynamic';

/**
 * A category's hub in the portal: where a menu heading leads (owner
 * instruction, 2026-09-27, evening).
 *
 * It lists the items the portal menu lists under that heading for the person
 * signed in — the same `portalNavigationFor`, so a site employee is not
 * offered an owner-only screen here either — each with a sentence on what it
 * is for. A category with nothing in it for them is not found, as it is not
 * shown in the menu; "הבית" is the portal's home.
 */
export default async function PortalAreaPage({
  params,
}: {
  params: Promise<{ category: string }>;
}) {
  const { category: key } = await params;
  if (!isNavCategoryKey(key)) notFound();
  if (key === 'home') redirect('/portal');

  const group = portalNavigationFor(isAccountOwner(await currentActor())).find(
    (candidate) => candidate.key === key,
  );
  if (group === undefined) notFound();

  return (
    <>
      <PageHeader title={navCategory(key).name} description="המסכים שבתחום הזה." />
      <CardGrid>
        {group.items.map((item) => (
          <Card key={item.href}>
            <RowLink href={item.href} label={item.label} />
            <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
              {item.description}
            </p>
          </Card>
        ))}
      </CardGrid>
    </>
  );
}
