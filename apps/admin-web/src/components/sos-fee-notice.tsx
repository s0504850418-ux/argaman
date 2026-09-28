import { getSiteContractTerms, getSitePlan } from '@argaman/api-client';
import type { CurrentActor } from '@argaman/api-client';
import { sosFeeNotice } from '@argaman/client-core';

import { serverApiClient } from '@/lib/api';
import { formatMoney } from '@/lib/format';

/**
 * "קריאת חירום היא בתשלום", before the call is sent (owner instruction,
 * round 2a item 2, 2026-09-29), beside the arrival commitment.
 *
 * The figure comes from reads the caller already holds (client-core
 * `sosFeeNotice` says who sees what): management the contract and the plan,
 * the office and the account owner the plan, a site employee no figure. A
 * read that fails leaves the warning without its figure rather than hiding
 * the warning.
 */
export async function SosFeeNotice({ siteId, actor }: { siteId: string; actor: CurrentActor }) {
  const client = serverApiClient();
  const readsPlan =
    actor.actor_type === 'employee'
      ? actor.role === 'owner_admin' || actor.role === 'office_staff'
      : actor.role === 'primary_account_owner';
  const readsContract = actor.actor_type === 'employee' && actor.role === 'owner_admin';

  const [plan, terms] = await Promise.all([
    readsPlan ? getSitePlan(client, siteId).catch(() => null) : Promise.resolve(null),
    readsContract ? getSiteContractTerms(client, siteId).catch(() => null) : Promise.resolve(null),
  ]);

  const notice = sosFeeNotice({
    ...(plan === null ? {} : { planRate: plan.current?.sos_hourly_rate ?? null }),
    ...(terms === null ? {} : { contractRate: terms.current?.agreed_sos_rate ?? null }),
    formatMoney,
  });

  return (
    <div className="rounded-md border border-gold bg-tint p-3 text-sm text-warn-text" role="note">
      <p className="font-heading font-bold">{notice.title}</p>
      {notice.lines.map((line) => (
        <p key={line} className="mt-1">
          {line}
        </p>
      ))}
    </div>
  );
}
