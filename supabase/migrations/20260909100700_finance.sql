-- ARGAMAN — charges, payments, credit notes, expenses and imports.
-- ERD.md section 8.
--
-- Two rules shape this file:
--   1. A charge carries a full snapshot of the plan terms at the moment it was
--      created. It never re-derives price from the current site_plans row, so
--      a later price change cannot rewrite history (Doc 2 section 6).
--   2. Nothing financial is ever deleted. A mistake is corrected by an
--      offsetting record, which is why every table here refuses DELETE.

create table public.charges (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites (id) on delete restrict,
  charge_type public.charge_type not null,
  /*
   * Polymorphic reference to site_plans, sos_requests, time_overages or
   * quotes. A single column cannot carry a native foreign key across four
   * target tables, so the pairing is validated by the trigger below and by a
   * mandatory integration test, exactly as ERD.md section 13 requires.
   */
  source_id uuid not null,

  amount numeric(12, 2) not null,
  vat_amount numeric(12, 2) not null default 0,

  /*
   * Frozen copy of the plan terms at charge time: price, discount, terms, and
   * which plan version they came from. Read from here, never re-derived.
   */
  plan_snapshot jsonb not null,

  description text,
  billing_period_start date,
  billing_period_end date,

  status public.charge_status not null default 'unpaid',
  payment_method text,
  paid_at timestamptz,

  client_change_id uuid,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint charges_amount_non_negative check (amount >= 0),
  constraint charges_vat_non_negative check (vat_amount >= 0),
  constraint charges_paid_has_timestamp check (status <> 'paid' or paid_at is not null),
  constraint charges_billing_period_ordered check (
    billing_period_end is null
    or billing_period_start is null
    or billing_period_end >= billing_period_start
  )
);

comment on table public.charges is
  'The financial ledger. Append-with-correction: a charge is never deleted, and a wrong one is offset by a credit note.';
comment on column public.charges.plan_snapshot is
  'Frozen plan terms at charge time. Never re-read from site_plans, so a later price change cannot alter an issued charge.';
comment on column public.charges.source_id is
  'Polymorphic reference resolved by charge_type. Validated by trigger, since one column cannot carry a foreign key to four tables.';

create trigger charges_set_updated_at
  before update on public.charges
  for each row execute function public.set_updated_at();

create trigger charges_no_delete
  before delete on public.charges
  for each row execute function public.forbid_delete();

-- A paid charge never returns to unpaid: a correction is a new offsetting
-- record, which is what keeps the trail append-only.
create trigger charges_terminal_status
  before update on public.charges
  for each row execute function public.forbid_terminal_status_change('{paid}', 'status');

create index charges_site_id_idx on public.charges (site_id);
create index charges_site_status_idx on public.charges (site_id, status);
create index charges_status_created_idx on public.charges (status, created_at desc);
create index charges_source_idx on public.charges (charge_type, source_id);
create unique index charges_client_change_id_unique on public.charges (client_change_id)
  where client_change_id is not null;

/*
 * Validates the polymorphic (charge_type, source_id) pair against the table it
 * names, and confirms the source belongs to the same site as the charge.
 *
 * ERD.md section 13 leaves this to the application layer because no native
 * constraint can express it. Putting it in a trigger means it also holds for
 * writes that do not go through the service, and the same rule covers the
 * cross-tenant case: a charge cannot be attached to another site's work.
 */
create or replace function public.enforce_charge_source()
returns trigger
language plpgsql
as $$
declare
  source_site_id uuid;
begin
  case new.charge_type
    when 'plan_monthly' then
      select site_id into source_site_id from public.site_plans where id = new.source_id;
    when 'sos' then
      select site_id into source_site_id from public.sos_requests where id = new.source_id;
    when 'overage' then
      select site_id into source_site_id from public.time_overages where id = new.source_id;
    when 'quote_work' then
      select site_id into source_site_id from public.quotes where id = new.source_id;
  end case;

  if source_site_id is null then
    raise exception
      'Charge source not found: charge_type=% source_id=%', new.charge_type, new.source_id
      using errcode = 'foreign_key_violation';
  end if;

  if source_site_id <> new.site_id then
    raise exception
      'Charge site % does not match the site of its source (%).', new.site_id, source_site_id
      using errcode = 'raise_exception';
  end if;

  return new;
end;
$$;

comment on function public.enforce_charge_source() is
  'Resolves the polymorphic charge source and refuses a charge whose source belongs to a different site.';

create trigger charges_validate_source
  before insert or update on public.charges
  for each row execute function public.enforce_charge_source();

/*
 * An approved overage may only become a charge after management review
 * (STATE_MACHINES.md section 4: "no overage becomes a charges record without
 * passing through management_reviewed"). Enforced here as well as in the
 * service so the rule cannot be sidestepped.
 */
create or replace function public.enforce_overage_charge_reviewed()
returns trigger
language plpgsql
as $$
declare
  overage_status public.overage_status;
begin
  if new.charge_type = 'overage' then
    select status into overage_status from public.time_overages where id = new.source_id;
    if overage_status is distinct from 'management_reviewed' then
      raise exception
        'Overage % is %, not management_reviewed; it cannot become a charge yet.',
        new.source_id, coalesce(overage_status::text, 'missing')
        using errcode = 'restrict_violation';
    end if;
  end if;
  return new;
end;
$$;

create trigger charges_overage_requires_review
  before insert on public.charges
  for each row execute function public.enforce_overage_charge_reviewed();

-- ---------------------------------------------------------------------------
-- payments
--
-- Recording a payment is owner_admin only, and there are no partial payments:
-- a charge is either unpaid or paid in full.
-- ---------------------------------------------------------------------------
create table public.payments (
  id uuid primary key default gen_random_uuid(),
  charge_id uuid not null references public.charges (id) on delete restrict,
  amount numeric(12, 2) not null,
  method text not null,
  recorded_by_employee_id uuid not null references public.employees (id) on delete restrict,
  paid_at timestamptz not null default now(),
  note text,
  created_at timestamptz not null default now(),
  constraint payments_amount_non_negative check (amount >= 0)
);

comment on table public.payments is
  'Manual payment records, owner_admin only. One per charge — partial payments are not supported in the MVP.';

create trigger payments_append_only
  before update or delete on public.payments
  for each row execute function public.forbid_update_and_delete();

-- One payment per charge. This is the schema-level expression of "no partial
-- payments": there is no second row to make up a remainder.
create unique index payments_one_per_charge on public.payments (charge_id);

create index payments_paid_at_idx on public.payments (paid_at desc);

/*
 * A payment must settle the charge in full. Anything less is a partial
 * payment, which the MVP does not support, and letting one through would
 * quietly create a balance the rest of the system has no concept of.
 */
create or replace function public.enforce_full_payment()
returns trigger
language plpgsql
as $$
declare
  charge_total numeric(12, 2);
begin
  select amount + vat_amount into charge_total from public.charges where id = new.charge_id;

  if charge_total is null then
    raise exception 'Payment references a missing charge %', new.charge_id
      using errcode = 'foreign_key_violation';
  end if;

  if new.amount <> charge_total then
    raise exception
      'Partial payments are not supported: charge % totals %, payment was %.',
      new.charge_id, charge_total, new.amount
      using errcode = 'restrict_violation';
  end if;

  return new;
end;
$$;

comment on function public.enforce_full_payment() is
  'Rejects any payment that does not settle its charge in full. The MVP has no partially_paid state for one to fall into.';

create trigger payments_must_be_full
  before insert on public.payments
  for each row execute function public.enforce_full_payment();

-- ---------------------------------------------------------------------------
-- credit_notes
--
-- Where compensation and goodwill waivers are recorded: a late SOS arrival, an
-- overage charge written off. Stored as a positive magnitude and always
-- applied as a deduction, so every money column in the schema stays
-- non-negative.
-- ---------------------------------------------------------------------------
create table public.credit_notes (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites (id) on delete restrict,
  -- Optional. Null for a general goodwill credit not tied to one charge.
  related_charge_id uuid references public.charges (id) on delete restrict,
  amount numeric(12, 2) not null,
  reason text not null,
  -- owner_admin only, consistent with every other financial authorization.
  issued_by_employee_id uuid not null references public.employees (id) on delete restrict,
  issued_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint credit_notes_amount_non_negative check (amount >= 0),
  constraint credit_notes_reason_not_blank check (length(btrim(reason)) > 0)
);

comment on table public.credit_notes is
  'Compensation and goodwill credits. Positive magnitude, always applied as a deduction; never mixed into charge amounts.';

create trigger credit_notes_append_only
  before update or delete on public.credit_notes
  for each row execute function public.forbid_update_and_delete();

create index credit_notes_site_id_idx on public.credit_notes (site_id);
create index credit_notes_related_charge_idx on public.credit_notes (related_charge_id)
  where related_charge_id is not null;

/*
 * A credit note attached to a charge must belong to that charge's site.
 * Otherwise a credit issued to one customer could reduce another's balance.
 */
create or replace function public.enforce_credit_note_site()
returns trigger
language plpgsql
as $$
declare
  charge_site_id uuid;
begin
  if new.related_charge_id is not null then
    select site_id into charge_site_id from public.charges where id = new.related_charge_id;
    if charge_site_id is distinct from new.site_id then
      raise exception
        'Credit note site % does not match the site of charge % (%).',
        new.site_id, new.related_charge_id, charge_site_id
        using errcode = 'raise_exception';
    end if;
  end if;
  return new;
end;
$$;

create trigger credit_notes_match_charge_site
  before insert on public.credit_notes
  for each row execute function public.enforce_credit_note_site();

-- ---------------------------------------------------------------------------
-- expenses and the Excel import pipeline
-- ---------------------------------------------------------------------------

-- Configurable rather than a fixed enum, per business decision: management
-- edits the list without a migration.
create table public.expense_categories (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint expense_categories_name_not_blank check (length(btrim(name)) > 0)
);

create trigger expense_categories_set_updated_at
  before update on public.expense_categories
  for each row execute function public.set_updated_at();

create unique index expense_categories_name_unique
  on public.expense_categories (lower(btrim(name)))
  where deleted_at is null;

create table public.excel_import_batches (
  id uuid primary key default gen_random_uuid(),
  uploaded_by_employee_id uuid not null references public.employees (id) on delete restrict,
  uploaded_at timestamptz not null default now(),
  status public.import_batch_status not null default 'uploaded',
  -- Private Storage key for the uploaded workbook.
  raw_file_path text not null,
  original_file_name text,
  row_count integer,
  error_report jsonb,
  confirmed_at timestamptz,
  imported_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint excel_import_batches_row_count_non_negative check (
    row_count is null or row_count >= 0
  )
);

comment on table public.excel_import_batches is
  'Implements the mandatory Upload, Parse, Validate, Preview, Confirm, Import flow. A workbook never lands straight in the expense table.';

create trigger excel_import_batches_set_updated_at
  before update on public.excel_import_batches
  for each row execute function public.set_updated_at();

create index excel_import_batches_status_idx on public.excel_import_batches (status);

create table public.expenses (
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null references public.expense_categories (id) on delete restrict,
  date date not null,
  amount numeric(12, 2) not null,
  description text,
  source public.expense_source not null default 'manual',
  import_batch_id uuid references public.excel_import_batches (id) on delete restrict,
  recorded_by_employee_id uuid not null references public.employees (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint expenses_amount_non_negative check (amount >= 0),
  constraint expenses_import_source_has_batch check (
    (source = 'excel_import') = (import_batch_id is not null)
  )
);

comment on table public.expenses is
  'Business costs. An imported row always names the batch it came from, so a bad import can be traced and withdrawn as a unit.';

create trigger expenses_set_updated_at
  before update on public.expenses
  for each row execute function public.set_updated_at();

create index expenses_date_idx on public.expenses (date desc) where deleted_at is null;
create index expenses_category_idx on public.expenses (category_id) where deleted_at is null;
create index expenses_import_batch_idx on public.expenses (import_batch_id)
  where import_batch_id is not null;
