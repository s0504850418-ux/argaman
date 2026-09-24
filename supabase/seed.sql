-- ARGAMAN — development and staging seed data.
--
-- NEVER RUNS AGAINST PRODUCTION. Production data is only ever created through
-- the real application, by owner_admin onboarding real customers
-- (PRE_IMPLEMENTATION_CHECKLIST.md section 5).
--
-- Everything below is fictional, and **no seeded identity has a password**.
--
-- This file is the one `[db.seed]` names in config.toml, so it runs on a local
-- `supabase db reset` and on `supabase db reset --linked` alike — against
-- Staging too. It used to give all nine identities one shared password written
-- here, owner_admin included: a Staging reset would have produced an
-- administrator anyone could sign in as by reading the repository (QA finding
-- H3). The identities now exist so the fictional staff and customers have
-- someone to belong to, and none of them can be signed into. Their addresses
-- are under the reserved .test domain, so no reset link can reach them either.
--
-- Signing in locally: `pnpm db:local-logins` gives these identities a password
-- on a local database only, and prints it once. Staging accounts are real ones,
-- created through the invitation flow; the first owner_admin is attached with
-- supabase/bootstrap/owner-admin.sql. See docs/STAGING_RUNBOOK.md step 8.
--
-- The script is idempotent: fixed UUIDs plus ON CONFLICT DO NOTHING, so
-- re-running it after a partial reset does not duplicate anything.

-- ---------------------------------------------------------------------------
-- Auth identities
-- ---------------------------------------------------------------------------
do $$
declare
  people jsonb := jsonb_build_array(
    jsonb_build_object('id', '00000000-0000-4000-8000-000000000001', 'email', 'owner@argaman.test'),
    jsonb_build_object('id', '00000000-0000-4000-8000-000000000002', 'email', 'office@argaman.test'),
    jsonb_build_object('id', '00000000-0000-4000-8000-000000000003', 'email', 'senior@argaman.test'),
    jsonb_build_object('id', '00000000-0000-4000-8000-000000000004', 'email', 'tech1@argaman.test'),
    jsonb_build_object('id', '00000000-0000-4000-8000-000000000005', 'email', 'tech2@argaman.test'),
    jsonb_build_object('id', '00000000-0000-4000-8000-000000000011', 'email', 'owner@bakery.test'),
    jsonb_build_object('id', '00000000-0000-4000-8000-000000000012', 'email', 'branch@bakery.test'),
    jsonb_build_object('id', '00000000-0000-4000-8000-000000000021', 'email', 'owner@deli.test'),
    jsonb_build_object('id', '00000000-0000-4000-8000-000000000022', 'email', 'branch@deli.test')
  );
  person jsonb;
begin
  for person in select * from jsonb_array_elements(people)
  loop
    /*
     * The token columns are written as empty strings rather than left NULL.
     * GoTrue scans them into Go strings, and a NULL makes every call to
     * `GET /auth/v1/admin/users` fail with "converting NULL to string is
     * unsupported" — which is the call the invitation flow makes first, so one
     * seeded row breaks inviting anybody at all.
     */
    insert into auth.users (
      instance_id, id, aud, role, email, encrypted_password,
      email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
      confirmation_token, recovery_token, email_change_token_new, email_change,
      email_change_token_current, phone_change, phone_change_token, reauthentication_token
    )
    values (
      '00000000-0000-0000-0000-000000000000',
      (person ->> 'id')::uuid,
      'authenticated',
      'authenticated',
      person ->> 'email',
      -- No password. Nothing in this file may make an identity sign-in-able.
      null,
      now(),
      '{"provider":"email","providers":["email"]}'::jsonb,
      '{}'::jsonb,
      '', '', '', '', '', '', '', ''
    )
    on conflict (id) do nothing;

    insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at)
    values (
      person ->> 'id',
      (person ->> 'id')::uuid,
      jsonb_build_object('sub', person ->> 'id', 'email', person ->> 'email'),
      'email',
      now()
    )
    on conflict (provider, provider_id) do nothing;
  end loop;
end
$$;

-- ---------------------------------------------------------------------------
-- Argaman staff — one of each role, so every permission path has a subject.
-- ---------------------------------------------------------------------------
insert into public.employees (id, auth_user_id, role, full_name, phone, territory, status)
values
  ('10000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001',
   'owner_admin', 'ניר בעל העסק', '050-0000001', 'ירושלים', 'active'),
  ('10000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000002',
   'office_staff', 'רונית משרד', '050-0000002', 'ירושלים', 'active'),
  ('10000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000003',
   'senior_technician', 'אבי טכנאי בכיר', '050-0000003', 'ירושלים', 'active'),
  ('10000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000004',
   'technician', 'משה טכנאי', '050-0000004', 'ירושלים', 'active'),
  ('10000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000005',
   'technician', 'דוד טכנאי', '050-0000005', 'ירושלים', 'active')
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Plan templates — the four packages the business sells.
-- ---------------------------------------------------------------------------
-- The owner's price list of 2026-09-24, every price before VAT. Two visits a
-- month is one every two weeks; four is weekly. The emergency rate is a term
-- of the package: a bigger package pays less per call-out hour.
--
-- These rows are a starting catalog, not a rule: management edits them on the
-- plan-templates screen, and a site plan snapshots its terms from one.
insert into public.plan_templates
  (id, name, visits_per_month, hours_per_visit, monthly_price, sos_hourly_rate)
values
  ('20000000-0000-4000-8000-000000000001', 'שירות בסיס', 2, 1.00, 1000.00, 400.00),
  ('20000000-0000-4000-8000-000000000002', 'שירות דו חודשי', 2, 2.00, 1600.00, 300.00),
  ('20000000-0000-4000-8000-000000000003', 'שירות שבועי', 4, 2.00, 2400.00, 250.00),
  ('20000000-0000-4000-8000-000000000004', 'שירות מקצועי', 4, 4.00, 4400.00, 200.00)
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Two customers, so every cross-tenant path has something real to fail against.
-- ---------------------------------------------------------------------------
-- Test data, and marked as such: nobody should mistake a seed customer for a
-- real one on a screen.
insert into public.customers (id, name, legal_name, status, notes)
values
  ('30000000-0000-4000-8000-000000000001', 'מאפיית הבוקר', 'מאפיית הבוקר בע"מ', 'active',
   'נתוני בדיקה (seed) - לא לקוח אמיתי.'),
  ('30000000-0000-4000-8000-000000000002', 'מעדניית הגליל', 'מעדניית הגליל בע"מ', 'active',
   'נתוני בדיקה (seed) - לא לקוח אמיתי.')
on conflict (id) do nothing;

insert into public.sites (id, customer_id, name, address, service_area, status)
values
  ('40000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001',
   'מאפיית הבוקר — טלביה', 'רחוב עזה 12, ירושלים', 'ירושלים', 'active'),
  ('40000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000001',
   'מאפיית הבוקר — רחביה', 'רחוב הפלמ"ח 40, ירושלים', 'ירושלים', 'active'),
  ('40000000-0000-4000-8000-000000000003', '30000000-0000-4000-8000-000000000002',
   'מעדניית הגליל — מרכז', 'רחוב יפו 88, ירושלים', 'ירושלים', 'active')
on conflict (id) do nothing;

insert into public.customer_users (id, customer_id, auth_user_id, role, full_name, phone, email)
values
  ('50000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001',
   '00000000-0000-4000-8000-000000000011', 'primary_account_owner',
   'שרה בעלת המאפייה', '052-0000011', 'owner@bakery.test'),
  ('50000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000001',
   '00000000-0000-4000-8000-000000000012', 'site_employee',
   'יוסי מנהל סניף', '052-0000012', 'branch@bakery.test'),
  ('50000000-0000-4000-8000-000000000003', '30000000-0000-4000-8000-000000000002',
   '00000000-0000-4000-8000-000000000021', 'primary_account_owner',
   'מירי בעלת המעדנייה', '052-0000021', 'owner@deli.test'),
  ('50000000-0000-4000-8000-000000000004', '30000000-0000-4000-8000-000000000002',
   '00000000-0000-4000-8000-000000000022', 'site_employee',
   'עומר מנהל סניף', '052-0000022', 'branch@deli.test')
on conflict (id) do nothing;

-- A site_employee reaches only the sites listed here; a primary_account_owner
-- reaches every site under their customer without a row.
insert into public.customer_user_site_access (customer_user_id, site_id)
values
  ('50000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000001'),
  ('50000000-0000-4000-8000-000000000004', '40000000-0000-4000-8000-000000000003')
on conflict (customer_user_id, site_id) do nothing;

-- ---------------------------------------------------------------------------
-- Plans. Site 2 carries a closed version followed by an upgrade, so the
-- versioning path has real history to read rather than a single row.
-- ---------------------------------------------------------------------------
insert into public.site_plans (
  id, site_id, based_on_template_id, plan_type, visits_per_month, hours_per_visit,
  monthly_price, sos_hourly_rate, min_visits_guaranteed, valid_from, valid_to,
  change_reason, created_by
)
values
  ('60000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001',
   '20000000-0000-4000-8000-000000000003', 'standard', 4, 2.00, 2400.00, 250.00, null,
   date_trunc('month', now() - interval '6 months')::date, null, 'התקשרות ראשונית',
   '10000000-0000-4000-8000-000000000001'),

  ('60000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000002',
   '20000000-0000-4000-8000-000000000001', 'standard', 2, 1.00, 1000.00, 400.00, null,
   date_trunc('month', now() - interval '8 months')::date,
   date_trunc('month', now() - interval '2 months')::date, 'התקשרות ראשונית',
   '10000000-0000-4000-8000-000000000001'),
  ('60000000-0000-4000-8000-000000000003', '40000000-0000-4000-8000-000000000002',
   '20000000-0000-4000-8000-000000000002', 'standard', 2, 2.00, 1600.00, 300.00, null,
   date_trunc('month', now() - interval '2 months')::date, null, 'שדרוג מסלול',
   '10000000-0000-4000-8000-000000000001'),

  -- A frozen plan at the confirmed defaults: half price, two visits guaranteed.
  ('60000000-0000-4000-8000-000000000004', '40000000-0000-4000-8000-000000000003',
   '20000000-0000-4000-8000-000000000001', 'frozen', 2, 1.00, 500.00, 400.00, 2,
   date_trunc('month', now() - interval '1 month')::date, null, 'הקפאה לבקשת הלקוח',
   '10000000-0000-4000-8000-000000000001')
on conflict (id) do nothing;

insert into public.recurring_visit_patterns (
  id, site_plan_id, frequency, day_of_week, start_time_local, duration_minutes,
  anchor_date, active
)
values
  ('70000000-0000-4000-8000-000000000001', '60000000-0000-4000-8000-000000000001',
   'weekly', 1, '08:00', 120, date_trunc('month', now() - interval '6 months')::date, true),
  ('70000000-0000-4000-8000-000000000002', '60000000-0000-4000-8000-000000000003',
   'biweekly', 3, '13:00', 120, date_trunc('month', now() - interval '2 months')::date, true),
  ('70000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000004',
   'biweekly', 2, '09:30', 60, date_trunc('month', now() - interval '1 month')::date, true)
on conflict (id) do nothing;

insert into public.expense_categories (id, name)
values
  ('80000000-0000-4000-8000-000000000001', 'דלק'),
  ('80000000-0000-4000-8000-000000000002', 'חלפים'),
  ('80000000-0000-4000-8000-000000000003', 'ביטוח'),
  ('80000000-0000-4000-8000-000000000004', 'שכר')
on conflict (id) do nothing;

insert into public.maintenance_checklist_templates (id, name, items, created_by_employee_id)
values
  ('90000000-0000-4000-8000-000000000001', 'תחזוקה מונעת — מקרר תעשייתי',
   '[
      {"key": "condenser", "label": "ניקוי מעבה"},
      {"key": "gas_pressure", "label": "בדיקת לחץ גז"},
      {"key": "door_seals", "label": "בדיקת אטמי דלת"},
      {"key": "temperature", "label": "מדידת טמפרטורה"},
      {"key": "drainage", "label": "בדיקת ניקוז"}
    ]'::jsonb,
   '10000000-0000-4000-8000-000000000001')
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- A near-term visit with an assigned technician and an open ticket, so the
-- technician day view and the customer ticket list are not empty on first run.
-- ---------------------------------------------------------------------------
insert into public.visits (
  id, site_id, site_plan_id, generated_from_pattern_id, scheduled_date,
  scheduled_start_time, planned_duration_minutes, status
)
values
  ('a0000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001',
   '60000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000001',
   current_date, '08:00', 120, 'scheduled'),
  ('a0000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000002',
   '60000000-0000-4000-8000-000000000003', '70000000-0000-4000-8000-000000000002',
   current_date + 1, '13:00', 120, 'scheduled'),
  ('a0000000-0000-4000-8000-000000000003', '40000000-0000-4000-8000-000000000003',
   '60000000-0000-4000-8000-000000000004', '70000000-0000-4000-8000-000000000003',
   current_date + 2, '09:30', 60, 'scheduled')
on conflict (id) do nothing;

insert into public.visit_assignments (visit_id, employee_id, role_on_visit, assigned_by_employee_id)
values
  ('a0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000004',
   'primary', '10000000-0000-4000-8000-000000000002'),
  ('a0000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000004',
   'primary', '10000000-0000-4000-8000-000000000002'),
  ('a0000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000005',
   'primary', '10000000-0000-4000-8000-000000000002')
on conflict (visit_id, employee_id) do nothing;

insert into public.tickets (
  id, site_id, visit_id, title, description, priority, status,
  created_by_type, created_by_customer_user_id
)
values
  ('b0000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001',
   'a0000000-0000-4000-8000-000000000001',
   'מקרר התצוגה לא מקרר מספיק', 'הטמפרטורה עולה מעל 8 מעלות בשעות אחר הצהריים.',
   'high', 'assigned_to_visit', 'customer_user', '50000000-0000-4000-8000-000000000001'),
  ('b0000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000003',
   'a0000000-0000-4000-8000-000000000003',
   'רעש חריג מהמדחס', 'רעש מתכתי שמתחיל אחרי כשעה של פעילות.',
   'normal', 'assigned_to_visit', 'customer_user', '50000000-0000-4000-8000-000000000003')
on conflict (id) do nothing;

insert into public.internal_notes (site_id, body, created_by_employee_id)
values
  ('40000000-0000-4000-8000-000000000001',
   'הלקוח מבקש להתקשר לפני הגעה. חניה זמינה בחצר האחורית.',
   '10000000-0000-4000-8000-000000000002')
on conflict do nothing;
