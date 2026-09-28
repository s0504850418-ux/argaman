-- ARGAMAN — payment terms per customer (owner instruction, 2026-09-27,
-- in answer to the navigation round's report: "תנאי תשלום לפי חוזה",
-- terms vary by customer's own contract).
--
-- Replaces the PAYMENT_LATE_AFTER_DAYS placeholder in owner-attention.ts
-- (see that file's own comment) with a real per-customer field, versioned
-- like site_contract_terms: a new version closes the one in force; a
-- version is never edited in place. Management only.
--
-- A customer with no version yet keeps today's behaviour exactly: a charge
-- is late 30 days after issue. This is the same "null = default" pattern
-- site_contract_terms already uses for service_schedule and agreed_sos_rate
-- — an absent row is a fallback, never a zero.

-- ---------------------------------------------------------------------------
-- customer_payment_terms — the terms agreed with one customer, versioned.
-- ---------------------------------------------------------------------------
create table public.customer_payment_terms (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers (id) on delete restrict,

  billing_method text not null,

  -- Set only when billing_method = 'monthly': a fixed calendar due date,
  -- not a rolling day count. invoice_day_of_month is when charges for the
  -- period are considered issued to the customer; due_day_of_month is the
  -- day of the following month payment is due by.
  invoice_day_of_month smallint,
  due_day_of_month smallint,

  -- Set only when billing_method = 'per_charge': net-X days from each
  -- charge's own issue date.
  due_days_after_charge integer,

  -- Display/flag only — neither is enforced automatically (owner-confirmed
  -- 2026-09-27): no auto-generated late-fee charge, no automatic block.
  late_fee_percent numeric(5, 2),
  credit_limit numeric(12, 2),

  notes text,
  valid_from date not null,
  -- Null: the version in force now.
  valid_to date,
  change_reason text,
  created_by_employee_id uuid not null references public.employees (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint customer_payment_terms_method_valid check (
    billing_method in ('monthly', 'per_charge')
  ),
  constraint customer_payment_terms_shape_matches_method check (
    (
      billing_method = 'monthly'
      and invoice_day_of_month is not null
      and due_day_of_month is not null
      and due_days_after_charge is null
    ) or (
      billing_method = 'per_charge'
      and due_days_after_charge is not null
      and invoice_day_of_month is null
      and due_day_of_month is null
    )
  ),
  constraint customer_payment_terms_invoice_day_range check (
    invoice_day_of_month is null or invoice_day_of_month between 1 and 28
  ),
  constraint customer_payment_terms_due_day_range check (
    due_day_of_month is null or due_day_of_month between 1 and 28
  ),
  constraint customer_payment_terms_due_days_positive check (
    due_days_after_charge is null or due_days_after_charge > 0
  ),
  constraint customer_payment_terms_late_fee_range check (
    late_fee_percent is null or (late_fee_percent >= 0 and late_fee_percent <= 100)
  ),
  constraint customer_payment_terms_credit_limit_positive check (
    credit_limit is null or credit_limit >= 0
  ),
  constraint customer_payment_terms_valid_range check (valid_to is null or valid_to > valid_from)
);

comment on table public.customer_payment_terms is
  'The payment terms agreed with one customer: billing method, due-date rule, late-fee percent (display only) and credit limit (flag only). Versioned like site_contract_terms: a change inserts a new row and closes the previous one. Management only. A customer with no version falls back to the 30-day placeholder in owner-attention.ts.';

create trigger customer_payment_terms_set_updated_at
  before update on public.customer_payment_terms
  for each row execute function public.set_updated_at();

alter table public.customer_payment_terms
  add constraint customer_payment_terms_no_overlapping_versions
  exclude using gist (
    customer_id with =,
    daterange(valid_from, valid_to, '[)') with &&
  );

create index customer_payment_terms_customer_idx
  on public.customer_payment_terms (customer_id, valid_from desc);

/*
 * A version's terms never change once written: what a charge was issued
 * under must stay readable. The only update allowed is closing a version
 * (setting valid_to, and change_reason with it) — same rule as
 * site_contract_terms_only_close.
 */
create or replace function public.customer_payment_terms_only_close()
returns trigger
language plpgsql
as $$
begin
  if new.customer_id is distinct from old.customer_id
     or new.billing_method is distinct from old.billing_method
     or new.invoice_day_of_month is distinct from old.invoice_day_of_month
     or new.due_day_of_month is distinct from old.due_day_of_month
     or new.due_days_after_charge is distinct from old.due_days_after_charge
     or new.late_fee_percent is distinct from old.late_fee_percent
     or new.credit_limit is distinct from old.credit_limit
     or new.notes is distinct from old.notes
     or new.valid_from is distinct from old.valid_from
     or new.created_by_employee_id is distinct from old.created_by_employee_id then
    raise exception 'A payment terms version is never edited in place; insert a new version.'
      using errcode = 'raise_exception';
  end if;
  return new;
end;
$$;

create trigger customer_payment_terms_versions_are_immutable
  before update on public.customer_payment_terms
  for each row execute function public.customer_payment_terms_only_close();

create trigger customer_payment_terms_no_delete
  before delete on public.customer_payment_terms
  for each row execute function public.forbid_update_and_delete();

-- Management only, in the data layer as in the API — same as site_contract_terms.
alter table public.customer_payment_terms enable row level security;

create policy customer_payment_terms_select_owner_admin on public.customer_payment_terms
  for select to authenticated
  using (public.auth_is_employee('owner_admin'));

-- 20260927495000 adds this restrictive policy to every table that already
-- has a permissive policy for authenticated, in a one-time loop at its own
-- apply time; a table created afterwards, like this one, needs the same
-- line itself or tests/permissions/rls-live-session.test.ts fails and names
-- it. Depends on public.auth_session_live_and_assured(), defined there.
create policy live_session_required on public.customer_payment_terms
  as restrictive for all to authenticated
  using ((select public.auth_session_live_and_assured()));

grant select on public.customer_payment_terms to authenticated;

-- ---------------------------------------------------------------------------
-- charges — freeze the applicable due date and terms at issue time, exactly
-- like plan_snapshot already freezes plan terms: a later change to a
-- customer's payment terms must never rewrite an already-issued charge.
-- ---------------------------------------------------------------------------
alter table public.charges
  add column due_date date,
  add column payment_terms_snapshot jsonb;

-- Backfill: every existing charge gets the same due date the placeholder
-- logic already gave it (30 days after issue), so this migration changes
-- nothing about who is flagged late today.
update public.charges
   set due_date = (created_at + interval '30 days')::date,
       payment_terms_snapshot = jsonb_build_object(
         'source', 'backfill_placeholder',
         'due_days_after_charge', 30
       )
 where due_date is null;

alter table public.charges
  alter column due_date set not null;

/*
 * insertCharge() (billing-service.ts) always computes and supplies a real
 * due_date before this trigger would ever act; it exists so a charge
 * inserted by any other path (a fixture, a future job) still gets the same
 * 30-day-after-issue placeholder rather than failing not-null. A plain
 * column default cannot do this: it cannot read the row's own created_at,
 * and a charge backdated by created_at (as fixtures do) needs a due_date
 * backdated to match, not one thirty days from the moment of insertion.
 */
create or replace function public.charges_default_due_date()
returns trigger
language plpgsql
as $$
begin
  if new.due_date is null then
    new.due_date := (new.created_at + interval '30 days')::date;
  end if;
  return new;
end;
$$;

create trigger charges_set_default_due_date
  before insert on public.charges
  for each row execute function public.charges_default_due_date();

create index charges_due_date_idx on public.charges (due_date) where status = 'unpaid';

comment on column public.charges.due_date is
  'Frozen at issue time from the customer''s payment terms in force then (or the 30-day placeholder if none existed). Never re-derived from customer_payment_terms, so a later change to terms cannot rewrite an issued charge''s due date.';
comment on column public.charges.payment_terms_snapshot is
  'Frozen copy of the payment terms applicable when this charge was issued (or {"source": "backfill_placeholder", "due_days_after_charge": 30} for charges issued before this feature). Never re-read from customer_payment_terms.';
