'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { setShowDemoData } from '@argaman/api-client';

import { serverApiClient } from '@/lib/api';
import { runAction, textField, withError } from '@/lib/forms';

/**
 * The "הצג נתוני הדגמה" switch (DECISIONS.md §42).
 *
 * A personal preference kept by the server, so it follows the employee from
 * the web to the phone. Every list and summary reads it on the next request;
 * nothing is deleted, the demonstration rows are only left out.
 */
export async function setShowDemoDataAction(formData: FormData) {
  const show = textField(formData, 'show') === 'true';
  const failure = await runAction(async () => {
    await setShowDemoData(serverApiClient(), show);
  });
  // Every screen reads the switch, so every cached screen is stale.
  revalidatePath('/', 'layout');
  if (failure !== null) redirect(withError('/dashboard', failure));
  redirect('/dashboard');
}
