'use server';

import { redirect } from 'next/navigation';

import { SIGN_OUT_SCOPE } from '@argaman/shared-types';

import { createSupabaseServerClient } from '@/lib/supabase/server';

/**
 * Leaving, on this computer.
 *
 * A server action, like signing in: the session is an httpOnly cookie set by
 * the server, so ending it is a server operation and the browser never holds
 * the token to discard. `redirect` throws, so it sits outside anything that
 * could catch it.
 *
 * **This session only** (`scope: 'local'`). supabase-js defaults `signOut()` to
 * `global`, so the call used to pass no scope and revoke every session the
 * account held: a senior technician signing out of the office computer signed
 * their own phone out in the field. The phone keeps its session now.
 *
 * Shared by the staff shell and the customer portal, which is why it lives
 * here rather than in either layout.
 */
export async function signOut() {
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut({ scope: SIGN_OUT_SCOPE.thisDevice });
  redirect('/login');
}

/**
 * Leaving, everywhere.
 *
 * `PRE_IMPLEMENTATION_CHECKLIST.md` section 8 asks for "logout all devices via
 * Supabase's session invalidation API", and this is it: `scope: 'global'`
 * revokes every refresh token the account holds, so a session on a phone that
 * has been lost stops working on its next refresh rather than at its own
 * expiry.
 *
 * Offered beside the ordinary sign-out rather than instead of it, because they
 * answer different questions. One is "I am done at this desk"; the other is "I
 * do not know where my phone is".
 */
export async function signOutEverywhere() {
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut({ scope: SIGN_OUT_SCOPE.everywhere });
  redirect('/login?signed_out=all');
}
