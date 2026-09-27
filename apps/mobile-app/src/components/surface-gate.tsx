import type { ReactNode } from 'react';
import { Redirect } from 'expo-router';

import { Loading, mfaStepOf, surfaceFor, useSession } from '@argaman/mobile-core';
import type { MobileSurface } from '@argaman/mobile-core';

/**
 * Keeps a surface to the roles it is for.
 *
 * A deep link, a stale navigation state or a person tapping "back" past the
 * landing can put the wrong role on a surface. This sends them to the landing,
 * which sends them to theirs. Nothing is enforced here — the API refuses the
 * requests such a screen would make regardless — but a screen full of refusals
 * teaches people to ignore refusals, and this keeps them from seeing one.
 */
export function SurfaceGate({
  surface,
  children,
}: {
  surface: MobileSurface;
  children: ReactNode;
}) {
  const { actor } = useSession();

  if (actor === null) return <Loading />;
  if (surfaceFor(actor) !== surface) return <Redirect href="/" />;
  // A second factor still to answer or to set up: the landing handles it.
  if (mfaStepOf(actor) !== 'none') return <Redirect href="/" />;

  return <>{children}</>;
}
