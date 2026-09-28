import { NextResponse, type NextRequest } from 'next/server';
import { createServerClient } from '@supabase/ssr';

import { isPublicPath } from '@/lib/auth-flow';
import { NO_REALTIME } from '@/lib/supabase/no-realtime';

/**
 * Refreshes the Supabase session on every request and keeps unauthenticated
 * callers out of the application.
 *
 * The redirect is a convenience, not the security boundary: the API checks the
 * token itself and RLS checks it again. Skipping this step would be annoying,
 * not dangerous.
 *
 * `proxy.ts`, not `middleware.ts` (QA low finding 5): Next 16 deprecates the
 * middleware file convention in favour of this one, with the same matcher and
 * the same request and response objects. A proxy always runs on the Node.js
 * runtime, which is what `@supabase/ssr` expects anyway; nothing here used an
 * Edge-only API.
 */
export async function proxy(request: NextRequest) {
  // The menu marks the screen the person is on (active item, bg-sky). A
  // server component cannot see the URL it is rendered for, so the path
  // rides in as a request header and `lib/current-path.ts` reads it back.
  request.headers.set('x-argaman-path', request.nextUrl.pathname);

  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL ?? '',
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '',
    {
      realtime: NO_REALTIME,
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (cookiesToSet) => {
          for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
          response = NextResponse.next({ request });
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(name, value, options);
          }
        },
      },
    },
  );

  const { data } = await supabase.auth.getUser();

  // The sign-in page and the account-link pages must be reachable without a
  // session: an invited person arrives with none, and used to be sent to
  // /login with no password to type (QA finding B2). Exact paths, not prefixes.
  if (data.user === null && !isPublicPath(request.nextUrl.pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    return NextResponse.redirect(url);
  }

  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*[.](?:svg|png|jpg|jpeg|gif|webp)$).*)'],
};
