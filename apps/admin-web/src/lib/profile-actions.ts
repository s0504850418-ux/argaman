'use server';

import { redirect } from 'next/navigation';

import { requestOwnPasswordReset, updateOwnProfile } from '@argaman/api-client';

import { serverApiClient } from '@/lib/api';
import { optionalTextField, runAction, textField, withDone, withError } from '@/lib/forms';

/**
 * The caller's own profile (fix run 2026-10-01, finding 13): the two server
 * actions behind `/profile` and `/portal/profile`. Both act on the signed-in
 * person alone — the API route carries no id — and the email is not here.
 */

export async function saveOwnProfile(formData: FormData) {
  const back = textField(formData, 'back') === '' ? '/profile' : textField(formData, 'back');

  const phone = optionalTextField(formData, 'phone');
  const failure = await runAction(async () => {
    await updateOwnProfile(serverApiClient(), {
      full_name: optionalTextField(formData, 'full_name'),
      ...(phone === null ? {} : { phone }),
    });
  });

  if (failure !== null) redirect(withError(back, failure));
  redirect(withDone(back));
}

export async function sendOwnPasswordReset(formData: FormData) {
  const back = textField(formData, 'back') === '' ? '/profile' : textField(formData, 'back');

  const failure = await runAction(async () => {
    await requestOwnPasswordReset(serverApiClient());
  });

  if (failure !== null) redirect(withError(back, failure));
  redirect(withDone(`${back}${back.includes('?') ? '&' : '?'}reset=1`));
}
