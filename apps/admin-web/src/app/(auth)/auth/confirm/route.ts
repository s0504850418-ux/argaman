import type { NextRequest } from 'next/server';

import { handleAuthConfirm } from '@/lib/auth-confirm';
import { publicEnv } from '@/lib/env';

export const dynamic = 'force-dynamic';

/** The link in the Invite and Reset Password e-mails lands here. See `lib/auth-flow.ts`. */
export async function GET(request: NextRequest) {
  const env = publicEnv();
  return handleAuthConfirm(request, {
    supabaseUrl: env.NEXT_PUBLIC_SUPABASE_URL,
    supabaseAnonKey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  });
}
