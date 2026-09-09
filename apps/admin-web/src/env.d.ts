/**
 * Next inlines `process.env.NEXT_PUBLIC_*` only when it is written as a
 * dot-access member expression, which the repo-wide
 * `noPropertyAccessFromIndexSignature` rule would otherwise forbid. Declaring
 * the keys makes them real properties rather than index-signature hits, so the
 * rule stays on everywhere and the bundler still sees what it needs.
 *
 * These are declared optional on purpose: at compile time nothing guarantees a
 * value is set. `publicEnv()` in src/lib/env.ts is the single place that turns
 * them into validated, non-optional configuration.
 */
declare namespace NodeJS {
  interface ProcessEnv {
    NEXT_PUBLIC_ARGAMAN_ENV?: string;
    NEXT_PUBLIC_SUPABASE_URL?: string;
    NEXT_PUBLIC_SUPABASE_ANON_KEY?: string;
    NEXT_PUBLIC_API_BASE_URL?: string;
  }
}
