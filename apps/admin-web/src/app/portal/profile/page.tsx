import { ProfileCard } from '@/components/profile-card';
import { ErrorPanel, PageHeader } from '@/components/ui';
import { currentActor } from '@/lib/actor';
import { CUSTOMER_USER_ROLE_LABELS } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/** The portal's "פרופיל" (fix run 2026-10-01, finding 13) — the same card. */
export default async function PortalProfilePage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; done?: string; reset?: string }>;
}) {
  const params = await searchParams;
  const actor = await currentActor();

  if (actor === null || actor.actor_type !== 'customer_user') {
    return (
      <>
        <PageHeader title="פרופיל" />
        <ErrorPanel error={new Error('לא מזוהה')} />
      </>
    );
  }

  return (
    <ProfileCard
      name={actor.full_name}
      roleLabel={CUSTOMER_USER_ROLE_LABELS[actor.role]}
      back="/portal/profile"
      error={params.error}
      done={params.done === '1'}
      resetSent={params.reset === '1'}
    />
  );
}
