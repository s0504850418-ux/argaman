import { notFound, redirect } from 'next/navigation';

import { isNavCategoryKey, navCategory } from '@argaman/client-core';

import { NavRow, NavRows } from '@/components/entity-ui';
import { PageHeader } from '@/components/ui';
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
      {/* The hub's rows read as the app's entity rows: the screen's name in
          bold, its sentence beneath, and the chevron that promises a screen. */}
      <NavRows>
        {group.items.map((item) => (
          <NavRow
            key={item.href}
            href={item.href}
            title={item.label}
            explanation={item.description}
          />
        ))}
      </NavRows>
    </>
  );
}
