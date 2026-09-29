import { redirect } from 'next/navigation';

import { getLead } from '@argaman/api-client';
import type { LeadDetail } from '@argaman/api-client';
import { leadWizardParams } from '@argaman/client-core';

import { ErrorPanel } from '@/components/ui';
import { serverApiClient } from '@/lib/api';

export const dynamic = 'force-dynamic';

/**
 * The old conversion form is removed (round 2b, DECISIONS.md §5 as amended
 * 2026-09-29): it created a site with no plan, and no screen does that any
 * more. Conversion now happens at the customer set-up wizard's finish, with
 * the wizard opened prefilled from the lead.
 *
 * This route survives only so old links and bookmarks keep working: it
 * forwards to the wizard, carrying the lead's values as the wizard's own
 * entry params plus `lead_id`. The wizard holds the guards — an already
 * converted lead gets the notice linking to its site, a lead that has not
 * been won gets the blocked notice.
 */
export default async function ConvertLeadPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  let lead: LeadDetail;
  try {
    lead = await getLead(serverApiClient(), id);
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  redirect(`/customers/new?${new URLSearchParams(leadWizardParams(lead)).toString()}`);
}
