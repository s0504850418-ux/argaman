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
 */
export async function createSupabaseServerClient() {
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
          // A server component cannot set cookies. The middleware refreshes the
          // session on every request, so the write is redundant rather than
          // lost.
        }
      },
    },
  });
}

/** The signed-in user's access token, or null when there is no session. */
export async function currentAccessToken(): Promise<string | null> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}
