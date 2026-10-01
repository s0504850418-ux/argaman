'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { startDisplayMode, stopDisplayMode } from '@argaman/api-client';

import { ownerApiClient } from '@/lib/api';
import { DISPLAY_COOKIE, displayModeState } from '@/lib/display-mode';
import { runAction, textField, withError } from '@/lib/forms';

/**
 * Entering and leaving display mode (finding 20). Both acts go through the
 * owner's own client — never the displayed one — because the server refuses
 * a start made as the mask; both are validated and audited server-side, and
 * the cookie only ever holds what the server answered.
 */

export async function startDisplay(formData: FormData) {
  const userType =
    textField(formData, 'user_type') === 'customer_user' ? 'customer_user' : 'employee';
  const userId = textField(formData, 'user_id');
  const back = textField(formData, 'back');

  // A direct user-to-user switch leaves the current mode first, audited.
  const previous = await displayModeState();

  let landing = '/dashboard';
  const failure = await runAction(async () => {
    const api = ownerApiClient();
    if (previous !== null) {
      await stopDisplayMode(api, { user_type: previous.user_type, user_id: previous.id });
    }
    const grant = await startDisplayMode(api, { user_type: userType, user_id: userId });
    (await cookies()).set(
      DISPLAY_COOKIE,
      JSON.stringify({
        value: grant.value,
        user_type: grant.displayed_user.user_type,
        id: grant.displayed_user.id,
        full_name: grant.displayed_user.full_name,
        role: grant.displayed_user.role,
      }),
      { path: '/', sameSite: 'lax' },
    );
    landing = grant.displayed_user.user_type === 'customer_user' ? '/portal' : '/dashboard';
  });

  if (failure !== null) redirect(withError(back === '' ? '/profile' : back, failure));
  redirect(landing);
}

export async function stopDisplay() {
  const mode = await displayModeState();
  if (mode !== null) {
    await runAction(async () => {
      await stopDisplayMode(ownerApiClient(), { user_type: mode.user_type, user_id: mode.id });
    });
  }
  (await cookies()).delete(DISPLAY_COOKIE);
  redirect('/dashboard');
}
