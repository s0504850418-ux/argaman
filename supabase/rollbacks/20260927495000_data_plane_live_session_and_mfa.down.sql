-- rollback-of: 20260927495000_data_plane_live_session_and_mfa.sql
-- policy: forward-fix-only
-- reason: undoing it drops the live_session_required policy from every table authenticated reads, so a signed-out or revoked token keeps reading through PostgREST for the rest of its life, and a management password without its second factor (a token at aal1) reads the whole tenant again - a security regression, while the migration changed nobody's reach, so there is nothing a rollback could fix
--
-- ARGAMAN - the down script of the data plane's live-session and second-factor
-- check (2026-09-27, release gates, found by part B2).
--
-- The migration adds one restrictive policy per table and the function it
-- calls. It widens nothing and narrows nobody's legitimate reads: a person
-- with a live session at the assurance their account requires sees exactly
-- what the permissive policies gave them before. So no fault can come from it
-- that dropping it would cure, and dropping it would reopen exactly what it
-- closed.
--
-- If the check turns out to refuse someone it should not, the fix is a new
-- migration that corrects public.auth_session_live_and_assured(), with its
-- reason (docs/RELEASE.md section 3.8).
--
-- Like 20260927410000 it is a barrier: down scripts run newest first, so
-- nothing older than it can be rolled back on a database that has it.
--
-- Run by mistake, this raises and changes nothing.

do $refuse$
begin
  raise exception
    'rollback of 20260927495000 refused: forward-fix only. Dropping live_session_required lets a revoked session and a password without its second factor read through PostgREST again; correct auth_session_live_and_assured() in a new migration instead.';
end
$refuse$;
