import { cache } from 'react';

import { cookies } from 'next/headers';
import { createServerClient } from '@supabase/ssr';

import { publicEnv } from '@/lib/env';
import { NO_REALTIME } from '@/lib/supabase/no-realtime';

/**
 * The Supabase client for server components and server actions.
 *
 * Only the anon key ever reaches this file. The service role key belongs to the
 * Edge Functions runtime and must never appear in the web app, where a mistake
 * would hand a browser bundle unrestricted database access.
 *
 * Memoised per request with React's `cache`, like `currentActor`: the cookie
 * jar it reads is itself per request, so one client per request is the same
 * client it would have built each time, minus the rebuilding. The memo lives
 * and dies with the request and is never shared between callers.
 */
export const createSupabaseServerClient = cache(async () => {
  const cookieStore = await cookies();
  const env = publicEnv();

  return createServerClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    realtime: NO_REALTIME,
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll: (cookiesToSet) => {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // A server component cannot set cookies. The proxy refreshes the
          // session on every request, so the write is redundant rather than
          // lost.
        }
      },
    },
  });
});

/**
 * The signed-in user's access token, or null when there is no session.
 *
 * Also memoised per request: every API read on a screen asks for it, and the
 * answer cannot change between the first ask and the last within one render.
 */
export const currentAccessToken = cache(async (): Promise<string | null> => {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
});
