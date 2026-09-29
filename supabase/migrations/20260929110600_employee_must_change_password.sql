-- ARGAMAN - employees.must_change_password (round 2b item 6, 2026-09-29;
-- DECISIONS.md section 8 as amended).
--
-- Management may create an employee with a one-time initial password instead
-- of an e-mail invitation, and may reset one the same way. From that moment
-- the account is marked here, and the first sign-in - web or phone - allows
-- nothing but choosing a new password: GET /me carries the flag, and
-- PATCH /me/preferences with password_was_changed clears it after the person
-- has chosen their own secret.
--
-- The flag is a state, not a secret: the password itself is generated
-- server-side, answered once and never stored - not in this table, not in the
-- audit log, and not in the idempotency replay store (the stored response is
-- redacted before it is written).
--
-- Nothing is backfilled: every existing account reads exactly as before.

alter table public.employees
  add column must_change_password boolean not null default false;

comment on column public.employees.must_change_password is
  'True while the account holds a management-issued initial password (DECISIONS.md section 8): the first sign-in must choose a new one. Never holds or implies the password itself.';
