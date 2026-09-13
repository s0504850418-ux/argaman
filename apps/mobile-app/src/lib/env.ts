import { z } from 'zod';

/**
 * Public client configuration for the installed app.
 *
 * `EXPO_PUBLIC_*` variables are inlined into the JavaScript bundle, so only
 * values that are safe to ship to a device belong here. The Supabase anon key
 * is safe by design — security comes from RLS, not from hiding it. The service
 * role key must never appear (PRE_IMPLEMENTATION_CHECKLIST.md section 4).
 */
const publicEnvSchema = z.object({
  EXPO_PUBLIC_ARGAMAN_ENV: z.enum(['local', 'dev', 'staging', 'production']),
  EXPO_PUBLIC_SUPABASE_URL: z.url(),
  EXPO_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1),
  EXPO_PUBLIC_API_BASE_URL: z.url(),
});

export type PublicEnv = z.infer<typeof publicEnvSchema>;

let cached: PublicEnv | null = null;

export function publicEnv(): PublicEnv {
  if (cached) return cached;

  const parsed = publicEnvSchema.safeParse({
    EXPO_PUBLIC_ARGAMAN_ENV: process.env.EXPO_PUBLIC_ARGAMAN_ENV,
    EXPO_PUBLIC_SUPABASE_URL: process.env.EXPO_PUBLIC_SUPABASE_URL,
    EXPO_PUBLIC_SUPABASE_ANON_KEY: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY,
    EXPO_PUBLIC_API_BASE_URL: process.env.EXPO_PUBLIC_API_BASE_URL,
  });

  if (!parsed.success) {
    const missing = parsed.error.issues.map((issue) => issue.path.join('.')).join(', ');
    throw new Error(
      `Missing or invalid public environment variables: ${missing}. ` +
        'Copy .env.example to .env.local and fill it in.',
    );
  }

  cached = parsed.data;
  return cached;
}
