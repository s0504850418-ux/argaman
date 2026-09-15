import { z } from 'zod';

import { API_BASE_PATH, isApiBaseUrl } from '@argaman/shared-types';

/**
 * Public client configuration, validated at module load so a misconfigured
 * deployment fails immediately and loudly rather than at the first request.
 *
 * Only values that are safe in a browser bundle belong here. The Supabase
 * service role key is deliberately absent and must never be added: it lives in
 * the Edge Functions runtime alone (PRE_IMPLEMENTATION_CHECKLIST.md section 4).
 */
const publicEnvSchema = z.object({
  NEXT_PUBLIC_ARGAMAN_ENV: z.enum(['local', 'dev', 'staging', 'production']),
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1),
  // The API function itself, not one segment short of it: `<project>/functions/v1`
  // sends every request to a function named after its route (QA finding B1).
  NEXT_PUBLIC_API_BASE_URL: z
    .url()
    .refine(isApiBaseUrl, { message: `must be the API function URL, ending in ${API_BASE_PATH}` }),
});

export type PublicEnv = z.infer<typeof publicEnvSchema>;

function readPublicEnv(): PublicEnv {
  // Next inlines process.env.NEXT_PUBLIC_* only for statically written keys,
  // so each one is spelled out rather than read from a loop.
  const parsed = publicEnvSchema.safeParse({
    NEXT_PUBLIC_ARGAMAN_ENV: process.env.NEXT_PUBLIC_ARGAMAN_ENV,
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    NEXT_PUBLIC_API_BASE_URL: process.env.NEXT_PUBLIC_API_BASE_URL,
  });

  if (!parsed.success) {
    const missing = parsed.error.issues.map((issue) => issue.path.join('.')).join(', ');
    throw new Error(
      `Admin web is missing or has invalid public environment variables: ${missing}. ` +
        'Copy apps/admin-web/.env.example to .env.local and fill it in.',
    );
  }
  return parsed.data;
}

let cached: PublicEnv | null = null;

export function publicEnv(): PublicEnv {
  cached ??= readPublicEnv();
  return cached;
}

export function isProduction(): boolean {
  return publicEnv().NEXT_PUBLIC_ARGAMAN_ENV === 'production';
}
