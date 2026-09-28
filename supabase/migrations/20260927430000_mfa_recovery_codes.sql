-- ARGAMAN — one-time recovery codes for the second factor (Doc 2 §19.2).
--
-- Doc 2 §19.2 makes MFA for management "Required before Production" and says
-- it cannot be postponed. The factor itself is Supabase Auth's TOTP, kept in
-- Supabase's own auth.mfa_factors; this migration adds only what Supabase does
-- not provide in a stable form: the way back in when the authenticator phone
-- is lost. Ten codes are issued at enrolment and shown once; each can be spent
-- once to remove the account's factors so the person can enrol again
-- (packages/server-core/src/routes/mfa.ts).
--
-- Never the code itself. Each row holds a PBKDF2-HMAC-SHA256 hash with its own
-- random salt, in the self-describing form
-- pbkdf2-sha256$<iterations>$<salt>$<hash> (base64url). The check constraint
-- below refuses anything else, so a plaintext code — twelve characters from a
-- base-32 alphabet, with or without dashes — cannot be written here by any
-- mistake in the application.
--
-- Keyed by the auth identity, like the factor it backs up, and gone with it:
-- deleting the identity deletes its codes.

create table public.mfa_recovery_codes (
  id uuid primary key default gen_random_uuid(),
  auth_user_id uuid not null references auth.users (id) on delete cascade,
  code_hash text not null,
  created_at timestamptz not null default now(),
  -- Set once, when the code is spent. A spent code is never accepted again.
  used_at timestamptz,
  constraint mfa_recovery_codes_hash_shape check (
    code_hash ~ '^pbkdf2-sha256\$[0-9]{4,7}\$[A-Za-z0-9_-]{16,}\$[A-Za-z0-9_-]{40,}$'
  ),
  constraint mfa_recovery_codes_used_after_created check (used_at is null or used_at >= created_at)
);

comment on table public.mfa_recovery_codes is
  'One-time recovery codes for the second factor (Doc 2 §19.2), hashed with a per-code salt. Server-only: RLS on, no policy, no client grant.';
comment on column public.mfa_recovery_codes.code_hash is
  'pbkdf2-sha256$<iterations>$<salt>$<hash>, base64url. Never the code.';

-- A redemption reads one account's unspent codes, and nothing else.
create index mfa_recovery_codes_unspent_idx
  on public.mfa_recovery_codes (auth_user_id)
  where used_at is null;

/*
 * Server-side machinery, like rate_limit_counters and idempotency_keys: RLS
 * on, no policy, and no grant to anon or authenticated. Nothing but the
 * server's own connection can read or write it — a signed-in client cannot
 * list its hashes, and cannot mint itself a code by inserting one.
 */
alter table public.mfa_recovery_codes enable row level security;
revoke all on public.mfa_recovery_codes from anon, authenticated;
