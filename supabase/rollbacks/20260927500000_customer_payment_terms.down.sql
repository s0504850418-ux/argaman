-- rollback-of: 20260927500000_customer_payment_terms.sql
-- policy: reversible
-- loses-table: public.customer_payment_terms
-- loses-column: public.charges.due_date
-- loses-column: public.charges.payment_terms_snapshot
-- refuses-when: any row exists in customer_payment_terms
-- refuses-when: a charge carries a real, non-backfill payment_terms_snapshot

-- ARGAMAN - the down script of customer payment terms (2026-09-27).
--
-- What it undoes: the table public.customer_payment_terms (its check
-- constraints, its exclusion constraint, its triggers, its index, its RLS
-- policies and comment), and the columns due_date / payment_terms_snapshot
-- on public.charges (with their index and comment).
--
-- What it loses, when it can run at all: due_date and payment_terms_snapshot
-- on every charge, and every version of every customer's payment terms.
-- Applying the migration again recomputes due_date the same way it did the
-- first time - (created_at + 30 days), the same placeholder every charge
-- already had before this feature existed - so on a database where nobody
-- has ever set a customer's real terms this loses nothing: the recomputed
-- value is identical to the one dropped.
--
-- When it refuses, changing nothing: while any row exists in
-- customer_payment_terms (the office has set a real, non-default term for at
-- least one customer - business configuration with no other copy), or while
-- any charge's payment_terms_snapshot carries a source other than
-- 'backfill_placeholder' (billing-service.ts wrote it from real terms or
-- from the running default, not from this migration's one-time backfill;
-- reapplying the migration would overwrite it with the generic 30-day
-- placeholder, silently changing who that charge says is late). Once the
-- office sets terms for even one customer, or once one charge is issued
-- after this migration runs, the rollback is refused - forward-fix instead.
--
-- Order on a hosted project (docs/RELEASE.md section 3.8): the code that
-- reads customer_payment_terms (packages/server-core/src/customer-payment-
-- terms.ts, billing-service.ts, owner-attention.ts, and the CRUD route) goes
-- back first. The script removes its own row from
-- supabase_migrations.schema_migrations.
--
-- Never under supabase/migrations: the CLI must never apply a down script.

do $refuse$
begin
  if exists (select 1 from public.customer_payment_terms) then
    raise exception
      'rollback of 20260927500000 refused: customer_payment_terms has at least one row - a customer''s real payment terms, with no other copy - which dropping the table would lose permanently. Forward-fix instead.';
  end if;
  if exists (
    select 1 from public.charges
     where payment_terms_snapshot ->> 'source' is distinct from 'backfill_placeholder'
  ) then
    raise exception
      'rollback of 20260927500000 refused: a charge carries a real payment_terms_snapshot (not this migration''s one-time backfill); dropping the column and reapplying the migration would silently rewrite its due date back to the generic 30-day placeholder. Forward-fix instead.';
  end if;
end
$refuse$;

alter table public.charges
  drop column due_date,
  drop column payment_terms_snapshot;

drop table public.customer_payment_terms;

do $history$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20260927500000';
  end if;
end
$history$;
