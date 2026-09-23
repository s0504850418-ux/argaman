-- Repair auth rows that were written by SQL rather than by Supabase Auth.
--
-- Two Staging test accounts (the senior technician and the site employee the
-- E2E suite lacked) were inserted straight into auth.users on 2026-09-23. A
-- row Auth did not write can lack what Auth's own inserts always set: the
-- timestamps, and the empty-string token columns. GoTrue then fails to read
-- the row at sign-in — "Scan error on column created_at: storing <nil> into
-- *time.Time" — and answers 500, which is what the role smoke saw on every
-- deploy ("sign-in as senior_technician answered 500").
--
-- This sets, on any such row, exactly the values Auth would have set, and
-- touches nothing else: a row Auth wrote has none of these nulls and is not
-- matched. Production has no SQL-made accounts, so it is a no-op there. It is
-- data, not schema; it lives in a migration because the deploy pipeline is
-- the one sanctioned writer to Staging, and because the repair must reach
-- every environment the rows might have been copied to.

update auth.users
   set created_at = coalesce(created_at, now()),
       updated_at = coalesce(updated_at, now()),
       confirmation_token = coalesce(confirmation_token, ''),
       recovery_token = coalesce(recovery_token, ''),
       email_change = coalesce(email_change, ''),
       email_change_token_new = coalesce(email_change_token_new, ''),
       email_change_token_current = coalesce(email_change_token_current, ''),
       phone_change = coalesce(phone_change, ''),
       phone_change_token = coalesce(phone_change_token, ''),
       reauthentication_token = coalesce(reauthentication_token, '')
 where created_at is null
    or updated_at is null
    or confirmation_token is null
    or recovery_token is null
    or email_change is null
    or email_change_token_new is null
    or email_change_token_current is null
    or phone_change is null
    or phone_change_token is null
    or reauthentication_token is null;

update auth.identities
   set created_at = coalesce(created_at, now()),
       updated_at = coalesce(updated_at, now())
 where created_at is null
    or updated_at is null;
