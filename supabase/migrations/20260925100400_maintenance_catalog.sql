-- ARGAMAN - the maintenance catalog: tiers A/B/C, their items, the fixed-price
-- surcharges and the reasons an emergency call is opened (owner approval,
-- 2026-09-24, second message; DECISIONS.md section 36).
--
-- Stage 1 is the catalog itself, managed on screen and read by every member of
-- staff so a technician can see what a tier includes. Nothing here charges
-- anything: linking work done to a tier and to the monthly hour quota is a
-- money rule the owner has not yet approved (stage 2).
--
-- The rule the tiers encode: each tier is worth one hour of the monthly quota;
-- what differs is how much is done in that hour. Heavier work, fewer items.
--
-- Permissions: one new matrix row, `maintenance_catalog` - read by every
-- employee role, created and updated by owner_admin alone. No customer role
-- reads it. As everywhere, writes go through the API as service_role; the
-- only RLS policies here are the SELECT ones.

-- ---------------------------------------------------------------------------
-- maintenance_rate_tiers - A, B, C.
-- ---------------------------------------------------------------------------
create table public.maintenance_rate_tiers (
  id uuid primary key default gen_random_uuid(),
  code text not null,
  name text not null,
  /** How many different items one use of the tier covers. Null: no limit set. */
  max_items integer,
  /** How many repairs of each item. Null: not limited separately (tier C). */
  max_repairs_per_item integer,
  /** Hours of the monthly quota one use is worth. */
  quota_hours numeric(5, 2) not null default 1.00,
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint maintenance_rate_tiers_code_not_blank check (length(btrim(code)) > 0),
  constraint maintenance_rate_tiers_name_not_blank check (length(btrim(name)) > 0),
  constraint maintenance_rate_tiers_max_items_positive check (max_items is null or max_items > 0),
  constraint maintenance_rate_tiers_max_repairs_positive
    check (max_repairs_per_item is null or max_repairs_per_item > 0),
  constraint maintenance_rate_tiers_quota_hours_positive check (quota_hours > 0)
);

comment on table public.maintenance_rate_tiers is
  'Maintenance tiers A/B/C. Each is worth quota_hours of the monthly quota; the difference is how many items and repairs that covers. Managed by owner_admin, read by all staff.';

create trigger maintenance_rate_tiers_set_updated_at
  before update on public.maintenance_rate_tiers
  for each row execute function public.set_updated_at();

create unique index maintenance_rate_tiers_code_unique
  on public.maintenance_rate_tiers (lower(btrim(code)));

-- ---------------------------------------------------------------------------
-- maintenance_catalog_items - the work each tier includes.
-- ---------------------------------------------------------------------------
create table public.maintenance_catalog_items (
  id uuid primary key default gen_random_uuid(),
  tier_id uuid not null references public.maintenance_rate_tiers (id),
  name text not null,
  /** A limit stated with the item, as the owner wrote it: "עד 2 מ"ר". */
  limit_note text,
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint maintenance_catalog_items_name_not_blank check (length(btrim(name)) > 0)
);

comment on table public.maintenance_catalog_items is
  'The work each maintenance tier includes. Retired, never deleted. Managed by owner_admin, read by all staff.';

create trigger maintenance_catalog_items_set_updated_at
  before update on public.maintenance_catalog_items
  for each row execute function public.set_updated_at();

create unique index maintenance_catalog_items_name_unique
  on public.maintenance_catalog_items (lower(btrim(name)));

create index maintenance_catalog_items_tier_idx
  on public.maintenance_catalog_items (tier_id, sort_order);

-- ---------------------------------------------------------------------------
-- maintenance_surcharges - fixed-price additions, before VAT.
-- ---------------------------------------------------------------------------
create table public.maintenance_surcharges (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  /** Before VAT. */
  amount numeric(12, 2) not null,
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint maintenance_surcharges_name_not_blank check (length(btrim(name)) > 0),
  constraint maintenance_surcharges_amount_positive check (amount > 0)
);

comment on table public.maintenance_surcharges is
  'Fixed-price additions to maintenance work, before VAT. Listed only: whether one is charged separately is not yet decided (stage 2).';

create trigger maintenance_surcharges_set_updated_at
  before update on public.maintenance_surcharges
  for each row execute function public.set_updated_at();

create unique index maintenance_surcharges_name_unique
  on public.maintenance_surcharges (lower(btrim(name)));

-- ---------------------------------------------------------------------------
-- sos_trigger_reasons - what an emergency call is for.
-- ---------------------------------------------------------------------------
create table public.sos_trigger_reasons (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint sos_trigger_reasons_name_not_blank check (length(btrim(name)) > 0)
);

comment on table public.sos_trigger_reasons is
  'The situations an emergency call is for. A reference list for now; an SOS request does not yet record one.';

create trigger sos_trigger_reasons_set_updated_at
  before update on public.sos_trigger_reasons
  for each row execute function public.set_updated_at();

create unique index sos_trigger_reasons_name_unique
  on public.sos_trigger_reasons (lower(btrim(name)));

-- ---------------------------------------------------------------------------
-- Row-level security: read by every employee role, nobody else.
-- ---------------------------------------------------------------------------
alter table public.maintenance_rate_tiers enable row level security;
alter table public.maintenance_catalog_items enable row level security;
alter table public.maintenance_surcharges enable row level security;
alter table public.sos_trigger_reasons enable row level security;

grant select on
  public.maintenance_rate_tiers,
  public.maintenance_catalog_items,
  public.maintenance_surcharges,
  public.sos_trigger_reasons
to authenticated;

grant all on
  public.maintenance_rate_tiers,
  public.maintenance_catalog_items,
  public.maintenance_surcharges,
  public.sos_trigger_reasons
to service_role;

create policy maintenance_rate_tiers_select_staff on public.maintenance_rate_tiers
  for select to authenticated
  using (public.auth_is_employee('owner_admin', 'senior_technician', 'office_staff', 'technician'));

create policy maintenance_catalog_items_select_staff on public.maintenance_catalog_items
  for select to authenticated
  using (public.auth_is_employee('owner_admin', 'senior_technician', 'office_staff', 'technician'));

create policy maintenance_surcharges_select_staff on public.maintenance_surcharges
  for select to authenticated
  using (public.auth_is_employee('owner_admin', 'senior_technician', 'office_staff', 'technician'));

create policy sos_trigger_reasons_select_staff on public.sos_trigger_reasons
  for select to authenticated
  using (public.auth_is_employee('owner_admin', 'senior_technician', 'office_staff', 'technician'));

-- ---------------------------------------------------------------------------
-- The owner's list, as written on 2026-09-24. Business data rather than test
-- data, so it is here rather than in the seed: every environment starts with
-- it, and from here on it is edited on screen.
-- ---------------------------------------------------------------------------
insert into public.maintenance_rate_tiers
  (id, code, name, max_items, max_repairs_per_item, quota_hours, sort_order)
values
  ('62000000-0000-4000-8000-000000000001', 'א', 'תעריף א''', 5, 3, 1.00, 1),
  ('62000000-0000-4000-8000-000000000002', 'ב', 'תעריף ב''', 2, 2, 1.00, 2),
  ('62000000-0000-4000-8000-000000000003', 'ג', 'תעריף ג''', 1, null, 1.00, 3)
on conflict (id) do nothing;

insert into public.maintenance_catalog_items (tier_id, name, limit_note, sort_order)
select '62000000-0000-4000-8000-000000000001'::uuid, item.name, null, item.ordinality::integer
  from unnest(array[
    'ידיות דלת', 'שימון ציר דלת', 'תיקון חלון', 'תיקון תריס', 'תיקון ברז',
    'תיקון אסלה', 'תיקון שקע חשמל', 'תיקון כיסא', 'תיקון שולחן',
    'ניקוי פילטר מזגן', 'התקנת מדפים', 'החלפת נורות', 'תליית תמונות'
  ]) with ordinality as item(name, ordinality)
on conflict do nothing;

insert into public.maintenance_catalog_items (tier_id, name, limit_note, sort_order)
select '62000000-0000-4000-8000-000000000002'::uuid, item.name, null, item.ordinality::integer
  from unnest(array[
    'התקנת מאוורר קיר', 'תיקון מאוורר תקרה', 'החלפת שקעים', 'החלפת מתגים',
    'החלפת ברז', 'הלחמת פריטים', 'החלפת מפסק חשמל', 'התקנת שעון שבת',
    'תיקון מצלמות שטח', 'התקנת תאורה', 'איטום נזילה חלון',
    'הרכבת כיסא משרדי', 'הרכבת שולחן משרדי', 'הדבקת מדבקות החלקה',
    'תיקון 4 עגלות סופר', 'תיקון דלת חדר קירור', 'תיקון מערכת השקיה'
  ]) with ordinality as item(name, ordinality)
on conflict do nothing;

insert into public.maintenance_catalog_items (tier_id, name, limit_note, sort_order)
select '62000000-0000-4000-8000-000000000003'::uuid, item.name, item.limit_note, item.ordinality::integer
  from unnest(
    array[
      'פתיחת סתימת כיור', 'פתיחת סתימת אסלה', 'החלפת אסלה', 'החלפת כיור',
      'החלפת חלון', 'תיקון מקרר', 'תיקון מצלמות אבטחה', 'התקנת מטהר מים',
      'התקנת עמדת שולחן טלפן', 'החלפת מים וניקוי אקווריום', 'התקנת וונטה',
      'התקנת מאוורר תקרה', 'טיפול גינה', 'התקנת ארון', 'הוספת פיוז',
      'תיקון קרמיקה', 'תיקון מרצפות', 'תיקון צבע', 'שפכטל', 'גבס', 'ריתוך',
      'טיפול יסודי מזגן'
    ],
    array[
      null, null, null, null,
      null, null, null, null,
      null, null, null,
      null, 'עד 2 מ"ר', 'עד 3 מ"ר', 'עד 2',
      'עד 2 מ"ר', 'עד 2 מ"ר', 'עד 3 מ"ר', 'עד 4 מ"ר', 'עד 4 מ"ר', 'עד 6 עבודות',
      'גז ושטיפה'
    ]
  ) with ordinality as item(name, limit_note, ordinality)
on conflict do nothing;

insert into public.maintenance_surcharges (name, amount, sort_order)
values ('פתיחת סתימת צנרת', 400.00, 1)
on conflict do nothing;

insert into public.sos_trigger_reasons (name, sort_order)
values
  ('הפסקת חשמל', 1),
  ('תקלת מיזוג', 2),
  ('הפסקת קירור', 3),
  ('בית/חדר נעול', 4),
  ('הצפת מים/ביוב', 5)
on conflict do nothing;
