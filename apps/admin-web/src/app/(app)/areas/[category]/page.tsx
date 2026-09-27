import { notFound, redirect } from 'next/navigation';

import { isNavCategoryKey, navCategory } from '@argaman/client-core';

import { Card, CardGrid, PageHeader, RowLink } from '@/components/ui';
import { asEmployee, currentActor } from '@/lib/actor';
import { landingPathFor, navigationFor } from '@/lib/navigation';

export const dynamic = 'force-dynamic';

/**
 * A category's hub: where a menu heading leads (owner instruction,
 * 2026-09-27, evening).
 *
 * It lists the items the menu lists under that heading for this role — the
 * same `navigationFor`, so the hub cannot offer a screen the menu withholds —
 * each with a sentence on what it is for. A category the role has nothing in
 * is not found here, as it is not shown in the menu. "הבית" is the role's own
 * first screen and "לקוחות" the customer list, so those two addresses send
 * the caller there rather than to a hub of one link.
 */
export default async function AreaPage({ params }: { params: Promise<{ category: string }> }) {
  const { category: key } = await params;
  if (!isNavCategoryKey(key)) notFound();
  if (key === 'customers') redirect('/customers');

  const actor = await currentActor();
  if (key === 'home') redirect(landingPathFor(actor));

  const group = navigationFor(asEmployee(actor)?.role).find((candidate) => candidate.key === key);
  if (group === undefined) notFound();

  return (
    <>
      <PageHeader
        title={navCategory(key).name}
        description="המסכים שבתחום הזה, לפי מה שהתפקיד שלך מאפשר."
      />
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
