-- rollback-of: 20260927410000_client_roles_least_privilege.sql
-- policy: forward-fix-only
-- reason: undoing it would hand anon and authenticated TRUNCATE, REFERENCES, TRIGGER and MAINTAIN on public tables again, anon EXECUTE on the SECURITY DEFINER helpers, and service_role UPDATE, DELETE and TRUNCATE on the append-only audit_log - a security regression, while the migration removed only privileges nothing uses, so there is nothing a rollback could fix
--
-- ARGAMAN - the down script of the client roles' least privilege
-- (2026-09-27, release gates item 4).
--
-- The migration only revokes. Every privilege it takes away was one no code
-- path used (PostgREST never issues TRUNCATE; the policies call the helpers
-- as authenticated; nothing updates, deletes or truncates the audit log). So
-- no fault can come from it that a re-grant would cure, and a re-grant would
-- reopen exactly what item 4 closed: TRUNCATE is not subject to row-level
-- security and fires no row trigger, so it empties an append-only table in
-- one statement.
--
-- If a privilege turns out to be needed after all, the fix is a new migration
-- that grants that one privilege to that one role, with its reason
-- (docs/RELEASE.md section 3.8).
--
-- Run by mistake, this raises and changes nothing.

do $refuse$
begin
  raise exception
    'rollback of 20260927410000 refused: forward-fix only. Re-granting TRUNCATE to the client roles is a security regression; grant the one privilege that is needed in a new migration instead.';
end
$refuse$;
