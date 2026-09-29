import { useCallback } from 'react';
import { Redirect, useLocalSearchParams } from 'expo-router';

import { getLead } from '@argaman/api-client';
import { leadWizardParams } from '@argaman/client-core';
import { useAsync, useSession } from '@argaman/mobile-core';

import { Loaded, OwnerOnly } from '@/components/staff-ui';

/**
 * The old conversion screen is removed (round 2b, DECISIONS.md §5 as amended
 * 2026-09-29): it created a site with no plan, and no screen does that any
 * more. Conversion now happens at the customer set-up wizard's finish
 * (`/staff/customers/new`), opened prefilled from the lead.
 *
 * This route survives only so old links keep working: it loads the lead and
 * forwards to the wizard with the lead's values as the wizard's own entry
 * params plus `lead_id`. The wizard holds the guards — already converted,
 * not won.
 */
export default function ConvertLeadScreen() {
  return (
    <OwnerOnly>
      <ConvertRedirect />
    </OwnerOnly>
  );
}

function ConvertRedirect() {
  const { api } = useSession();
  const { id } = useLocalSearchParams<{ id: string }>();
  const load = useCallback(() => getLead(api, id), [api, id]);
  const state = useAsync(load, [api, id]);

  return (
    <Loaded state={state} notFound="הליד לא נמצא.">
      {(lead) => (
        <Redirect href={{ pathname: '/staff/customers/new', params: leadWizardParams(lead) }} />
      )}
    </Loaded>
  );
}
