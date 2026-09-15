import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import type { CookieOptions } from '@supabase/ssr';

import { completeAuthLink, errorPath, readAuthLink } from './auth-flow';
import { NO_REALTIME } from './supabase/no-realtime';

/**
 * `/auth/confirm`: turns an invitation or recovery link into a session.
 *
 * The session cookies Supabase sets while verifying are collected and placed on
 * the redirect itself, so the next page already has them. The redirect is built
 * from scratch — never from the incoming URL — so no token hash or code is
 * carried onward, and `no-referrer` keeps the link out of the next request's
 * Referer header.
 *
 * Kept apart from the route file, with its configuration passed in, so the
 * tests drive the real `@supabase/ssr` client against a model auth server.
 */

export interface ConfirmConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
  /** Only the tests pass one. */
  fetch?: typeof fetch | undefined;
}

interface PendingCookie {
  name: string;
  value: string;
  options: CookieOptions;
}

export async function handleAuthConfirm(
  request: NextRequest,
  config: ConfirmConfig,
): Promise<NextResponse> {
  const pending: PendingCookie[] = [];

  const supabase = createServerClient(config.supabaseUrl, config.supabaseAnonKey, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (cookiesToSet) => {
        for (const cookie of cookiesToSet) pending.push(cookie);
      },
    },
    realtime: NO_REALTIME,
    ...(config.fetch === undefined ? {} : { global: { fetch: config.fetch } }),
  });

  const outcome = await completeAuthLink(supabase.auth, readAuthLink(request.nextUrl));
  const target = new URL(outcome.ok ? outcome.destination : errorPath(outcome.reason), request.url);

  const response = NextResponse.redirect(target, { status: 303 });
  // In order, so a later write to the same cookie wins, as it would in a browser.
  for (const { name, value, options } of pending) response.cookies.set(name, value, options);
  response.headers.set('Cache-Control', 'no-store');
  response.headers.set('Referrer-Policy', 'no-referrer');
  return response;
}
