-- ARGAMAN - a month of demonstration data, on Staging only (2026-09-27).
--
-- Owner instruction, part G: a realistic September 2026 the owner can show,
-- marked so that one action sets it aside (DECISIONS.md section 42). Every
-- row carries is_demo = true. Nothing existing is changed or deleted.
--
-- Where it runs. On Staging and nowhere else: the block below does nothing
-- unless the seed's fictitious staff (10000000-...-0001 to -0005, the ones no
-- one can sign in as) and the owner's real price list (20000000-...-0001 to
-- -0004) are both already in the database. Production never ran the seed; a
-- test database has neither; a local `db reset` runs the seed after the
-- migrations, so there too this finds nothing and returns.
--
-- Who is in it. Fictitious customers, sites and leads, with no phone number
-- and no e-mail address, so no link on a screen can reach a real person. The
-- work is done by the seed's fictitious staff. The rows are written straight
-- into the tables, so no business event is raised and no message is queued;
-- the SOS reminder sweep skips demonstration calls in any case.
--
-- The numbers follow the rules the system computes with:
--   * an SOS call is billed rate x max(1 hour, arrival to departure), the rate
--     from the site's contract terms before its plan (section 32);
--   * a call opened outside the service window starts its commitment at the
--     next opening, and Friday is always closed (sections 37 and 38);
--   * a completed visit's actual time leaves the quota through the ledger
--     trigger (section 40);
--   * VAT is 18%; a payment is the charge in full;
--   * the one credit sits inside the customer's open balance and its charge.
--
-- Idempotent: a second run finds the first customer and returns.

do $demo$
declare
  owner_id constant uuid := '10000000-0000-4000-8000-000000000001';
  office_id constant uuid := '10000000-0000-4000-8000-000000000002';
  avi_id constant uuid := '10000000-0000-4000-8000-000000000003';
  moshe_id constant uuid := '10000000-0000-4000-8000-000000000004';
  david_id constant uuid := '10000000-0000-4000-8000-000000000005';

  cat_payroll uuid;
  cat_vehicle uuid;
  cat_equipment uuid;
  cat_rent uuid;
  cat_insurance uuid;
  cat_telecom uuid;
  cat_other uuid;
  cat_parts uuid;
  cat_subcontract uuid;

  tier_a uuid;
  tier_b uuid;

  reason_power uuid;
  reason_ac uuid;
  reason_cooling uuid;
  reason_flood uuid;

  pipe_surcharge uuid;
begin
  -- ------------------------------------------------------------------------
  -- Staging only.
  -- ------------------------------------------------------------------------
  if (select count(*) from public.employees
       where deleted_at is null and status::text = 'active'
         and ((id = owner_id and role::text = 'owner_admin')
           or (id = office_id and role::text = 'office_staff')
           or (id = avi_id and role::text = 'senior_technician')
           or (id = moshe_id and role::text = 'technician')
           or (id = david_id and role::text = 'technician'))) <> 5
     or (select count(*) from public.plan_templates
          where deleted_at is null and is_active
            and ((id = '20000000-0000-4000-8000-000000000001' and monthly_price = 1000.00)
              or (id = '20000000-0000-4000-8000-000000000002' and monthly_price = 1600.00)
              or (id = '20000000-0000-4000-8000-000000000003' and monthly_price = 2400.00)
              or (id = '20000000-0000-4000-8000-000000000004' and monthly_price = 4400.00))) <> 4
  then
    raise notice 'demonstration month: not the Staging database; nothing loaded';
    return;
  end if;

  if exists (select 1 from public.customers where id = 'de000001-0000-4000-8000-000000000001') then
    raise notice 'demonstration month: already loaded; nothing to do';
    return;
  end if;

  select id into cat_payroll from public.expense_categories
   where btrim(name) = 'שכר' and deleted_at is null and is_payroll;
  select id into cat_vehicle from public.expense_categories
   where btrim(name) = 'רכב ודלק' and deleted_at is null;
  select id into cat_equipment from public.expense_categories
   where btrim(name) = 'ציוד' and deleted_at is null;
  select id into cat_rent from public.expense_categories
   where btrim(name) = 'שכירות' and deleted_at is null;
  select id into cat_insurance from public.expense_categories
   where btrim(name) = 'ביטוח' and deleted_at is null;
  select id into cat_telecom from public.expense_categories
   where btrim(name) = 'תקשורת' and deleted_at is null;
  select id into cat_other from public.expense_categories
   where btrim(name) = 'אחר' and deleted_at is null;
  select id into cat_parts from public.expense_categories
   where btrim(name) = 'חלקים וחומרים' and deleted_at is null;
  select id into cat_subcontract from public.expense_categories
   where btrim(name) = 'קבלני משנה' and deleted_at is null;

  select id into tier_a from public.maintenance_rate_tiers where code = 'א' and is_active;
  select id into tier_b from public.maintenance_rate_tiers where code = 'ב' and is_active;

  select id into reason_power from public.sos_trigger_reasons where name = 'הפסקת חשמל';
  select id into reason_ac from public.sos_trigger_reasons where name = 'תקלת מיזוג';
  select id into reason_cooling from public.sos_trigger_reasons where name = 'הפסקת קירור';
  select id into reason_flood from public.sos_trigger_reasons where name = 'הצפת מים/ביוב';

  select id into pipe_surcharge from public.maintenance_surcharges
   where name = 'פתיחת סתימת צנרת' and amount = 400.00 and is_active
   order by created_at limit 1;

  if cat_payroll is null or cat_vehicle is null or cat_equipment is null or cat_rent is null
     or cat_insurance is null or cat_telecom is null or cat_other is null or cat_parts is null
     or cat_subcontract is null or tier_a is null or tier_b is null or reason_power is null
     or reason_ac is null or reason_cooling is null or reason_flood is null
     or pipe_surcharge is null then
    raise notice 'demonstration month: reference data missing; nothing loaded';
    return;
  end if;

  -- ------------------------------------------------------------------------
  -- Customers and sites. C5 and C6 came from leads converted in August.
  -- ------------------------------------------------------------------------
  insert into public.customers (id, name, legal_name, status, is_demo, created_at, updated_at)
  select v.id::uuid, v.name, v.legal_name, 'active', true, v.at::timestamptz, v.at::timestamptz
    from (values
      ('de000001-0000-4000-8000-000000000001', 'מאפיית השדה', 'מאפיית השדה בע"מ', '2026-07-14 11:20+03'),
      ('de000001-0000-4000-8000-000000000002', 'רשת קפה לילך', 'לילך קפה ומאפה בע"מ', '2026-07-21 09:40+03'),
      ('de000001-0000-4000-8000-000000000003', 'מסעדת הגפן', 'הגפן מסעדות (2019) בע"מ', '2026-07-23 15:05+03'),
      ('de000001-0000-4000-8000-000000000004', 'מלון חוף התכלת', 'חוף התכלת אירוח בע"מ', '2026-07-28 12:30+03'),
      ('de000001-0000-4000-8000-000000000005', 'סופרמרקט השכונה', 'השכונה סחר קמעונאי בע"מ', '2026-08-28 10:15+03'),
      ('de000001-0000-4000-8000-000000000006', 'חדר כושר פולס', 'פולס ספורט בע"מ', '2026-08-31 16:45+03')
    ) as v(id, name, legal_name, at);

  insert into public.sites (id, customer_id, name, address, service_area, status, is_demo, created_at, updated_at)
  select v.id::uuid, v.customer_id::uuid, v.name, v.address, v.area, 'active', true,
         v.at::timestamptz, v.at::timestamptz
    from (values
      ('de000002-0000-4000-8000-000000000001', 'de000001-0000-4000-8000-000000000001',
       'מאפיית השדה - סניף רמת גן', 'ביאליק 42, רמת גן', 'גוש דן', '2026-07-14 11:25+03'),
      ('de000002-0000-4000-8000-000000000002', 'de000001-0000-4000-8000-000000000002',
       'קפה לילך - סניף דיזנגוף', 'דיזנגוף 180, תל אביב', 'גוש דן', '2026-07-21 09:45+03'),
      ('de000002-0000-4000-8000-000000000003', 'de000001-0000-4000-8000-000000000002',
       'קפה לילך - סניף הרצליה', 'סוקולוב 55, הרצליה', 'השרון', '2026-07-21 09:50+03'),
      ('de000002-0000-4000-8000-000000000004', 'de000001-0000-4000-8000-000000000003',
       'מסעדת הגפן - סניף ירושלים', 'עמק רפאים 30, ירושלים', 'ירושלים', '2026-07-23 15:10+03'),
      ('de000002-0000-4000-8000-000000000005', 'de000001-0000-4000-8000-000000000004',
       'מלון חוף התכלת - סניף בת ים', 'רחוב הים 12, בת ים', 'גוש דן', '2026-07-28 12:35+03'),
      ('de000002-0000-4000-8000-000000000006', 'de000001-0000-4000-8000-000000000005',
       'סופרמרקט השכונה - סניף גבעתיים', 'כצנלסון 88, גבעתיים', 'גוש דן', '2026-08-28 10:15+03'),
      ('de000002-0000-4000-8000-000000000007', 'de000001-0000-4000-8000-000000000006',
       'חדר כושר פולס - סניף פתח תקווה', 'ז''בוטינסקי 120, פתח תקווה', 'גוש דן', '2026-08-31 16:45+03')
    ) as v(id, customer_id, name, address, area, at);

  -- ------------------------------------------------------------------------
  -- Plans, one per site, copied from the owner's price list, all four used:
  -- S1, S6 basic; S2, S7 bi-monthly; S3, S4 weekly; S5 professional.
  -- ------------------------------------------------------------------------
  insert into public.site_plans
    (id, site_id, based_on_template_id, plan_type, visits_per_month, hours_per_visit,
     monthly_price, sos_hourly_rate, valid_from, change_reason, created_by, is_demo,
     created_at, updated_at)
  select v.id::uuid, v.site_id::uuid, t.id, 'standard', t.visits_per_month, t.hours_per_visit,
         t.monthly_price, t.sos_hourly_rate, v.valid_from::date, 'הצטרפות', owner_id, true,
         v.at::timestamptz, v.at::timestamptz
    from (values
      ('de000003-0000-4000-8000-000000000001', 'de000002-0000-4000-8000-000000000001',
       '20000000-0000-4000-8000-000000000001', '2026-08-01', '2026-07-14 11:30+03'),
      ('de000003-0000-4000-8000-000000000002', 'de000002-0000-4000-8000-000000000002',
       '20000000-0000-4000-8000-000000000002', '2026-08-01', '2026-07-21 10:00+03'),
      ('de000003-0000-4000-8000-000000000003', 'de000002-0000-4000-8000-000000000003',
       '20000000-0000-4000-8000-000000000003', '2026-08-01', '2026-07-21 10:05+03'),
      ('de000003-0000-4000-8000-000000000004', 'de000002-0000-4000-8000-000000000004',
       '20000000-0000-4000-8000-000000000003', '2026-08-01', '2026-07-23 15:20+03'),
      ('de000003-0000-4000-8000-000000000005', 'de000002-0000-4000-8000-000000000005',
       '20000000-0000-4000-8000-000000000004', '2026-08-01', '2026-07-28 12:40+03'),
      ('de000003-0000-4000-8000-000000000006', 'de000002-0000-4000-8000-000000000006',
       '20000000-0000-4000-8000-000000000001', '2026-09-01', '2026-08-28 10:20+03'),
      ('de000003-0000-4000-8000-000000000007', 'de000002-0000-4000-8000-000000000007',
       '20000000-0000-4000-8000-000000000002', '2026-09-01', '2026-08-31 16:50+03')
    ) as v(id, site_id, template_id, valid_from, at)
    join public.plan_templates t on t.id = v.template_id::uuid;

  -- The hotel: night coverage on its service days, and an agreed emergency
  -- rate of 500 on a plan whose rate is 200. The default weekly window.
  insert into public.site_contract_terms
    (id, site_id, service_schedule, night_coverage, agreed_sos_rate, notes, valid_from,
     change_reason, created_by_employee_id, is_demo, created_at, updated_at)
  values
    ('de000004-0000-4000-8000-000000000001', 'de000002-0000-4000-8000-000000000005', null, true,
     500.00, 'כיסוי לילה בימי השירות; תעריף חירום מוסכם 500 לשעה', '2026-08-01', 'חוזה שנתי',
     owner_id, true, '2026-07-28 12:45+03', '2026-07-28 12:45+03');

  -- ------------------------------------------------------------------------
  -- Visits. Completed ones carry their clocks, and the ledger trigger records
  -- their actual time against the month's quota. Two were cancelled with a
  -- reason; the rest of the month is scheduled.
  -- ------------------------------------------------------------------------
  insert into public.visits
    (id, site_id, site_plan_id, scheduled_date, scheduled_start_time, planned_duration_minutes,
     status, actual_start_at, actual_end_at, cancelled_reason, cancelled_at, is_demo,
     created_at, updated_at)
  select v.id::uuid, v.site_id::uuid, v.plan_id::uuid, v.day::date, v.start_time::time, v.planned,
         v.status::public.visit_status, v.started::timestamptz, v.ended::timestamptz,
         v.cancel_reason, v.cancelled::timestamptz, true,
         '2026-08-25 09:00+03'::timestamptz,
         coalesce(v.ended::timestamptz, v.cancelled::timestamptz, '2026-08-25 09:00+03'::timestamptz)
    from (values
      -- S1 bakery: basic, 2 x 1 hour
      ('de000005-0000-4000-8000-000000000001', 'de000002-0000-4000-8000-000000000001', 'de000003-0000-4000-8000-000000000001',
       '2026-09-08', '07:30', 60, 'completed', '2026-09-08 07:35+03', '2026-09-08 08:30+03', null, null),
      ('de000005-0000-4000-8000-000000000002', 'de000002-0000-4000-8000-000000000001', 'de000003-0000-4000-8000-000000000001',
       '2026-09-22', '07:30', 60, 'completed', '2026-09-22 07:30+03', '2026-09-22 08:40+03', null, null),
      -- S2 cafe Dizengoff: bi-monthly, 2 x 2 hours
      ('de000005-0000-4000-8000-000000000003', 'de000002-0000-4000-8000-000000000002', 'de000003-0000-4000-8000-000000000002',
       '2026-09-03', '14:00', 120, 'completed', '2026-09-03 14:05+03', '2026-09-03 16:10+03', null, null),
      ('de000005-0000-4000-8000-000000000004', 'de000002-0000-4000-8000-000000000002', 'de000003-0000-4000-8000-000000000002',
       '2026-09-17', '14:00', 120, 'completed', '2026-09-17 14:00+03', '2026-09-17 16:10+03', null, null),
      -- S3 cafe Herzliya: weekly, 4 x 2 hours
      ('de000005-0000-4000-8000-000000000005', 'de000002-0000-4000-8000-000000000003', 'de000003-0000-4000-8000-000000000003',
       '2026-09-02', '08:00', 120, 'completed', '2026-09-02 08:00+03', '2026-09-02 09:55+03', null, null),
      ('de000005-0000-4000-8000-000000000006', 'de000002-0000-4000-8000-000000000003', 'de000003-0000-4000-8000-000000000003',
       '2026-09-09', '08:00', 120, 'completed', '2026-09-09 08:10+03', '2026-09-09 10:05+03', null, null),
      ('de000005-0000-4000-8000-000000000007', 'de000002-0000-4000-8000-000000000003', 'de000003-0000-4000-8000-000000000003',
       '2026-09-16', '08:00', 120, 'completed', '2026-09-16 08:00+03', '2026-09-16 10:20+03', null, null),
      ('de000005-0000-4000-8000-000000000008', 'de000002-0000-4000-8000-000000000003', 'de000003-0000-4000-8000-000000000003',
       '2026-09-23', '08:00', 120, 'cancelled', null, null,
       'הלקוח ביקש לדחות - ספירת מלאי בסניף באותו בוקר', '2026-09-20 11:05+03'),
      ('de000005-0000-4000-8000-000000000009', 'de000002-0000-4000-8000-000000000003', 'de000003-0000-4000-8000-000000000003',
       '2026-09-30', '08:00', 120, 'scheduled', null, null, null, null),
      -- S4 restaurant: weekly, 4 x 2 hours
      ('de000005-0000-4000-8000-000000000010', 'de000002-0000-4000-8000-000000000004', 'de000003-0000-4000-8000-000000000004',
       '2026-09-06', '10:00', 120, 'completed', '2026-09-06 10:00+03', '2026-09-06 12:05+03', null, null),
      ('de000005-0000-4000-8000-000000000011', 'de000002-0000-4000-8000-000000000004', 'de000003-0000-4000-8000-000000000004',
       '2026-09-14', '10:00', 120, 'completed', '2026-09-14 10:00+03', '2026-09-14 12:45+03', null, null),
      ('de000005-0000-4000-8000-000000000012', 'de000002-0000-4000-8000-000000000004', 'de000003-0000-4000-8000-000000000004',
       '2026-09-20', '10:00', 120, 'completed', '2026-09-20 10:05+03', '2026-09-20 12:00+03', null, null),
      ('de000005-0000-4000-8000-000000000013', 'de000002-0000-4000-8000-000000000004', 'de000003-0000-4000-8000-000000000004',
       '2026-09-27', '10:00', 120, 'scheduled', null, null, null, null),
      -- S5 hotel: professional, 4 x 4 hours
      ('de000005-0000-4000-8000-000000000014', 'de000002-0000-4000-8000-000000000005', 'de000003-0000-4000-8000-000000000005',
       '2026-09-01', '09:00', 240, 'completed', '2026-09-01 09:00+03', '2026-09-01 12:50+03', null, null),
      ('de000005-0000-4000-8000-000000000015', 'de000002-0000-4000-8000-000000000005', 'de000003-0000-4000-8000-000000000005',
       '2026-09-08', '09:00', 240, 'completed', '2026-09-08 09:00+03', '2026-09-08 13:10+03', null, null),
      ('de000005-0000-4000-8000-000000000016', 'de000002-0000-4000-8000-000000000005', 'de000003-0000-4000-8000-000000000005',
       '2026-09-15', '09:00', 240, 'completed', '2026-09-15 09:10+03', '2026-09-15 13:15+03', null, null),
      ('de000005-0000-4000-8000-000000000017', 'de000002-0000-4000-8000-000000000005', 'de000003-0000-4000-8000-000000000005',
       '2026-09-22', '09:00', 240, 'completed', '2026-09-22 09:00+03', '2026-09-22 12:40+03', null, null),
      ('de000005-0000-4000-8000-000000000018', 'de000002-0000-4000-8000-000000000005', 'de000003-0000-4000-8000-000000000005',
       '2026-10-06', '09:00', 240, 'scheduled', null, null, null, null),
      -- S6 supermarket: basic, 2 x 1 hour, from September
      ('de000005-0000-4000-8000-000000000019', 'de000002-0000-4000-8000-000000000006', 'de000003-0000-4000-8000-000000000006',
       '2026-09-10', '07:00', 60, 'completed', '2026-09-10 07:00+03', '2026-09-10 08:05+03', null, null),
      ('de000005-0000-4000-8000-000000000020', 'de000002-0000-4000-8000-000000000006', 'de000003-0000-4000-8000-000000000006',
       '2026-09-24', '07:00', 60, 'cancelled', null, null,
       'הסניף סגור לקבלת סחורה לחג; תואם ביקור חלופי ב-28/9', '2026-09-23 16:30+03'),
      ('de000005-0000-4000-8000-000000000021', 'de000002-0000-4000-8000-000000000006', 'de000003-0000-4000-8000-000000000006',
       '2026-09-28', '07:00', 60, 'scheduled', null, null, null, null),
      -- S7 gym: bi-monthly, 2 x 2 hours, from September
      ('de000005-0000-4000-8000-000000000022', 'de000002-0000-4000-8000-000000000007', 'de000003-0000-4000-8000-000000000007',
       '2026-09-07', '12:00', 120, 'completed', '2026-09-07 12:00+03', '2026-09-07 13:55+03', null, null),
      ('de000005-0000-4000-8000-000000000023', 'de000002-0000-4000-8000-000000000007', 'de000003-0000-4000-8000-000000000007',
       '2026-09-23', '12:00', 120, 'completed', '2026-09-23 12:00+03', '2026-09-23 14:05+03', null, null)
    ) as v(id, site_id, plan_id, day, start_time, planned, status, started, ended, cancel_reason, cancelled);

  insert into public.visit_assignments
    (visit_id, employee_id, role_on_visit, assigned_by_employee_id, assigned_at, is_demo)
  select v.visit_id::uuid, v.employee_id, 'primary', office_id, '2026-08-25 09:30+03', true
    from (values
      ('de000005-0000-4000-8000-000000000001', moshe_id), ('de000005-0000-4000-8000-000000000002', moshe_id),
      ('de000005-0000-4000-8000-000000000003', david_id), ('de000005-0000-4000-8000-000000000004', david_id),
      ('de000005-0000-4000-8000-000000000005', moshe_id), ('de000005-0000-4000-8000-000000000006', moshe_id),
      ('de000005-0000-4000-8000-000000000007', moshe_id), ('de000005-0000-4000-8000-000000000008', moshe_id),
      ('de000005-0000-4000-8000-000000000009', moshe_id), ('de000005-0000-4000-8000-000000000010', avi_id),
      ('de000005-0000-4000-8000-000000000011', avi_id), ('de000005-0000-4000-8000-000000000012', avi_id),
      ('de000005-0000-4000-8000-000000000013', avi_id), ('de000005-0000-4000-8000-000000000014', avi_id),
      ('de000005-0000-4000-8000-000000000015', david_id), ('de000005-0000-4000-8000-000000000016', david_id),
      ('de000005-0000-4000-8000-000000000017', david_id), ('de000005-0000-4000-8000-000000000018', david_id),
      ('de000005-0000-4000-8000-000000000019', moshe_id), ('de000005-0000-4000-8000-000000000020', moshe_id),
      ('de000005-0000-4000-8000-000000000021', moshe_id), ('de000005-0000-4000-8000-000000000022', david_id),
      ('de000005-0000-4000-8000-000000000023', david_id)
    ) as v(visit_id, employee_id);

  -- ------------------------------------------------------------------------
  -- Tickets, by the maintenance catalog. The restaurant's cold-room door was
  -- planned as one hour of tier B and took two and a half: the tier gap the
  -- owner's summary flags.
  -- ------------------------------------------------------------------------
  insert into public.tickets
    (id, site_id, visit_id, title, description, priority, estimated_minutes, status,
     created_by_type, created_by_employee_id, maintenance_tier_id, is_demo, created_at, updated_at)
  select v.id::uuid, v.site_id::uuid, v.visit_id::uuid, v.title, v.description,
         v.priority::public.ticket_priority, v.estimate, v.status::public.ticket_status,
         'employee', office_id, v.tier, true, v.opened::timestamptz,
         coalesce(v.done::timestamptz, v.opened::timestamptz)
    from (values
      ('de000006-0000-4000-8000-000000000001', 'de000002-0000-4000-8000-000000000002', 'de000005-0000-4000-8000-000000000004',
       'ברז דולף בעמדת הבר', 'טפטוף קבוע מהברז, גם כשהוא סגור עד הסוף.', 'high', 60, 'done', tier_b,
       '2026-09-14 12:20+03', '2026-09-17 15:20+03'),
      ('de000006-0000-4000-8000-000000000002', 'de000002-0000-4000-8000-000000000005', 'de000005-0000-4000-8000-000000000015',
       'נזילה מהחלון בחדר 214', 'מים נכנסים ליד מסגרת החלון בזמן גשם.', 'normal', 60, 'done', tier_b,
       '2026-09-05 18:40+03', '2026-09-08 10:20+03'),
      ('de000006-0000-4000-8000-000000000003', 'de000002-0000-4000-8000-000000000004', 'de000005-0000-4000-8000-000000000011',
       'דלת חדר הקירור לא נסגרת עד הסוף', 'הציר התחתון שחוק והמנעול לא נתפס.', 'high', 60, 'done', tier_b,
       '2026-09-10 21:15+03', '2026-09-14 12:40+03'),
      ('de000006-0000-4000-8000-000000000004', 'de000002-0000-4000-8000-000000000003', null,
       'מדף בחזית הסניף התרופף', 'המדף העליון מעל הוויטרינה זז כשמניחים עליו משקל.', 'low', null, 'open', null,
       '2026-09-24 17:05+03', null),
      ('de000006-0000-4000-8000-000000000005', 'de000002-0000-4000-8000-000000000001', 'de000005-0000-4000-8000-000000000002',
       'החלפת נורות בחלל האפייה', 'שלוש נורות שרופות מעל שולחן העבודה.', 'normal', 30, 'done', tier_a,
       '2026-09-16 06:50+03', '2026-09-22 08:25+03'),
      ('de000006-0000-4000-8000-000000000006', 'de000002-0000-4000-8000-000000000006', 'de000005-0000-4000-8000-000000000021',
       'תיקון 4 עגלות סופר', 'גלגלים תקועים בארבע עגלות.', 'normal', 60, 'assigned_to_visit', tier_b,
       '2026-09-21 09:30+03', null)
    ) as v(id, site_id, visit_id, title, description, priority, estimate, status, tier, opened, done);

  insert into public.ticket_status_history
    (ticket_id, from_status, to_status, changed_by_type, changed_by_employee_id, changed_at, is_demo)
  select v.ticket_id::uuid, v.from_status::public.ticket_status, v.to_status::public.ticket_status,
         'employee', v.employee_id, v.at::timestamptz, true
    from (values
      ('de000006-0000-4000-8000-000000000001', null, 'open', office_id, '2026-09-14 12:20+03'),
      ('de000006-0000-4000-8000-000000000001', 'open', 'assigned_to_visit', office_id, '2026-09-14 12:25+03'),
      ('de000006-0000-4000-8000-000000000001', 'assigned_to_visit', 'in_progress', david_id, '2026-09-17 14:10+03'),
      ('de000006-0000-4000-8000-000000000001', 'in_progress', 'done', david_id, '2026-09-17 15:20+03'),
      ('de000006-0000-4000-8000-000000000002', null, 'open', office_id, '2026-09-05 18:40+03'),
      ('de000006-0000-4000-8000-000000000002', 'open', 'assigned_to_visit', office_id, '2026-09-06 08:30+03'),
      ('de000006-0000-4000-8000-000000000002', 'assigned_to_visit', 'in_progress', david_id, '2026-09-08 09:15+03'),
      ('de000006-0000-4000-8000-000000000002', 'in_progress', 'done', david_id, '2026-09-08 10:20+03'),
      ('de000006-0000-4000-8000-000000000003', null, 'open', office_id, '2026-09-10 21:15+03'),
      ('de000006-0000-4000-8000-000000000003', 'open', 'assigned_to_visit', office_id, '2026-09-11 08:10+03'),
      ('de000006-0000-4000-8000-000000000003', 'assigned_to_visit', 'in_progress', avi_id, '2026-09-14 10:10+03'),
      ('de000006-0000-4000-8000-000000000003', 'in_progress', 'done', avi_id, '2026-09-14 12:40+03'),
      ('de000006-0000-4000-8000-000000000004', null, 'open', office_id, '2026-09-24 17:05+03'),
      ('de000006-0000-4000-8000-000000000005', null, 'open', office_id, '2026-09-16 06:50+03'),
      ('de000006-0000-4000-8000-000000000005', 'open', 'assigned_to_visit', office_id, '2026-09-16 08:00+03'),
      ('de000006-0000-4000-8000-000000000005', 'assigned_to_visit', 'in_progress', moshe_id, '2026-09-22 07:35+03'),
      ('de000006-0000-4000-8000-000000000005', 'in_progress', 'done', moshe_id, '2026-09-22 08:25+03'),
      ('de000006-0000-4000-8000-000000000006', null, 'open', office_id, '2026-09-21 09:30+03'),
      ('de000006-0000-4000-8000-000000000006', 'open', 'assigned_to_visit', office_id, '2026-09-23 16:40+03')
    ) as v(ticket_id, from_status, to_status, employee_id, at);

  -- ------------------------------------------------------------------------
  -- Emergency calls, every one resolved, with arrival and departure. Priced
  -- with the one rate:
  --   S1  400 (plan)     Friday, 1:20 on site  = 533.33
  --   S2  300 (plan)     in hours, 1:30        = 450.00
  --   S3  250 (plan)     arrived late, 1:00    = 250.00
  --   S4  250 (plan)     after 21:00, 3:00     = 750.00
  --   S4  250 (plan)     1:30 + pipe surcharge = 375.00 + 400.00
  --   S5  500 (contract) at night, 2:00        = 1,000.00
  --   S7  300 (plan)     0:30, first hour      = 300.00
  -- ------------------------------------------------------------------------
  insert into public.sos_requests
    (id, site_id, assigned_employee_id, claimed_by_employee_id, status, description,
     requested_at, commitment_starts_at, arrival_target_at, claimed_at, en_route_at,
     technician_arrived_at, technician_departed_at, departure_source,
     departure_recorded_by_employee_id, resolved_at, compensation_due, contract_terms_id,
     sos_trigger_reason_id, created_by_employee_id, is_demo, created_at, updated_at)
  select v.id::uuid, v.site_id::uuid, v.tech, v.tech, 'resolved', v.description,
         v.requested::timestamptz, v.commitment::timestamptz,
         v.commitment::timestamptz + interval '3 hours',
         v.claimed::timestamptz, v.en_route::timestamptz, v.arrived::timestamptz,
         v.departed::timestamptz, 'technician', v.tech, v.resolved::timestamptz, v.late,
         v.terms::uuid, v.reason, office_id, true, v.requested::timestamptz, v.resolved::timestamptz
    from (values
      -- Friday: closed, so the commitment starts on Sunday at 07:00.
      ('de000007-0000-4000-8000-000000000001', 'de000002-0000-4000-8000-000000000001', moshe_id,
       'אין חשמל בחלל האפייה, התנורים כבויים.', reason_power,
       '2026-09-18 11:30+03', '2026-09-20 07:00+03', '2026-09-20 07:10+03', '2026-09-20 08:00+03',
       '2026-09-20 08:30+03', '2026-09-20 09:50+03', '2026-09-20 09:55+03', false, null),
      -- Inside the window: the commitment starts when the call is opened.
      ('de000007-0000-4000-8000-000000000002', 'de000002-0000-4000-8000-000000000002', david_id,
       'המזגן בסלון הישיבה מפסיק לעבוד כל כמה דקות.', reason_ac,
       '2026-09-15 10:05+03', '2026-09-15 10:05+03', '2026-09-15 10:07+03', '2026-09-15 10:40+03',
       '2026-09-15 11:20+03', '2026-09-15 12:50+03', '2026-09-15 12:55+03', false, null),
      -- The arrival commitment missed: on site 4:25 after it started.
      ('de000007-0000-4000-8000-000000000003', 'de000002-0000-4000-8000-000000000003', moshe_id,
       'המזגן בחלל הקופות לא מקרר.', reason_ac,
       '2026-09-14 09:00+03', '2026-09-14 09:00+03', '2026-09-14 09:20+03', '2026-09-14 12:30+03',
       '2026-09-14 13:25+03', '2026-09-14 14:25+03', '2026-09-14 14:30+03', true, null),
      -- After 21:00 on Sunday: the commitment starts on Monday at 07:00.
      ('de000007-0000-4000-8000-000000000004', 'de000002-0000-4000-8000-000000000004', avi_id,
       'חדר הקירור לא מקרר, הטמפרטורה עולה.', reason_cooling,
       '2026-09-06 22:40+03', '2026-09-07 07:00+03', '2026-09-07 07:05+03', '2026-09-07 07:40+03',
       '2026-09-07 08:15+03', '2026-09-07 11:15+03', '2026-09-07 11:20+03', false, null),
      -- The blocked drain that needed the catalog's pipe surcharge.
      ('de000007-0000-4000-8000-000000000005', 'de000002-0000-4000-8000-000000000004', avi_id,
       'הצפה במטבח, מים עולים מהניקוז.', reason_flood,
       '2026-09-22 16:00+03', '2026-09-22 16:00+03', '2026-09-22 16:05+03', '2026-09-22 16:30+03',
       '2026-09-22 17:10+03', '2026-09-22 18:40+03', '2026-09-22 18:45+03', false, null),
      -- Night coverage: at 02:10 on a service day the commitment starts at once.
      ('de000007-0000-4000-8000-000000000006', 'de000002-0000-4000-8000-000000000005', avi_id,
       'צינור פרץ בחדר 108, מים במסדרון.', reason_flood,
       '2026-09-17 02:10+03', '2026-09-17 02:10+03', '2026-09-17 02:15+03', '2026-09-17 02:40+03',
       '2026-09-17 03:30+03', '2026-09-17 05:30+03', '2026-09-17 05:35+03', false,
       'de000004-0000-4000-8000-000000000001'),
      -- Half an hour on site: the first hour is the minimum.
      ('de000007-0000-4000-8000-000000000007', 'de000002-0000-4000-8000-000000000007', david_id,
       'הפסקת חשמל בחדר ההלבשה.', reason_power,
       '2026-09-10 13:00+03', '2026-09-10 13:00+03', '2026-09-10 13:03+03', '2026-09-10 13:30+03',
       '2026-09-10 14:00+03', '2026-09-10 14:30+03', '2026-09-10 14:35+03', false, null)
    ) as v(id, site_id, tech, description, reason, requested, commitment, claimed, en_route,
           arrived, departed, resolved, late, terms);

  insert into public.sos_escalation_log
    (sos_request_id, event_type, actor_employee_id, previous_state, new_state, detail, occurred_at, is_demo)
  select s.id, e.event_type::public.sos_event_type, e.actor, e.previous_state::public.sos_status,
         e.new_state::public.sos_status, e.detail, e.at, true
    from public.sos_requests s
   cross join lateral (values
     ('created', office_id, null, 'open',
      case when s.commitment_starts_at > s.requested_at
           then 'נפתחה מחוץ לשעות השירות; ההתחייבות מתחילה בפתיחה הבאה' end,
      s.requested_at),
     ('claimed', s.claimed_by_employee_id, 'open', 'claimed', null, s.claimed_at),
     ('departed', s.claimed_by_employee_id, 'en_route', 'en_route', null, s.technician_departed_at),
     ('resolved', s.claimed_by_employee_id, 'en_route', 'resolved', null, s.resolved_at)
   ) as e(event_type, actor, previous_state, new_state, detail, at)
   where s.id in (
     'de000007-0000-4000-8000-000000000001', 'de000007-0000-4000-8000-000000000002',
     'de000007-0000-4000-8000-000000000003', 'de000007-0000-4000-8000-000000000004',
     'de000007-0000-4000-8000-000000000005', 'de000007-0000-4000-8000-000000000006',
     'de000007-0000-4000-8000-000000000007');

  -- The pipe surcharge: proposed on site, approved by the restaurant's manager
  -- on the phone, recorded by the office - approved before it is charged.
  insert into public.surcharge_applications
    (id, site_id, surcharge_id, sos_request_id, name, amount, status, note,
     requested_by_employee_id, requested_at, decided_at, approval_channel, approver_name,
     recorded_by_employee_id, is_demo, created_at, updated_at)
  values
    ('de00000d-0000-4000-8000-000000000001', 'de000002-0000-4000-8000-000000000004', pipe_surcharge,
     'de000007-0000-4000-8000-000000000005', 'פתיחת סתימת צנרת', 400.00, 'approved',
     'סתימה בקו הניקוז הראשי של המטבח', avi_id, '2026-09-22 17:25+03', '2026-09-22 17:35+03',
     'phone', 'אורי - מנהל המסעדה', office_id, true, '2026-09-22 17:25+03', '2026-09-22 17:35+03');

  -- ------------------------------------------------------------------------
  -- Time overages: one approved and reviewed (and charged), one rejected.
  -- ------------------------------------------------------------------------
  insert into public.time_overages
    (id, visit_id, site_id, estimated_extra_minutes, estimated_extra_cost, status, reason,
     created_by_employee_id, management_reviewed_by_employee_id, management_reviewed_at, is_demo,
     created_at, updated_at)
  values
    ('de000008-0000-4000-8000-000000000001', 'de000005-0000-4000-8000-000000000011',
     'de000002-0000-4000-8000-000000000004', 45, 225.00, 'management_reviewed',
     'החלפת הציר והמנעול בדלת חדר הקירור דרשה פירוק של המסגרת', avi_id, owner_id,
     '2026-09-15 09:00+03', true, '2026-09-14 11:55+03', '2026-09-15 09:00+03'),
    ('de000008-0000-4000-8000-000000000002', 'de000005-0000-4000-8000-000000000003',
     'de000002-0000-4000-8000-000000000002', 30, 200.00, 'rejected',
     'בקשה להחליף באותו ביקור גם את ברז המטבח', david_id, null, null, true,
     '2026-09-03 15:45+03', '2026-09-03 15:50+03');

  insert into public.overage_approvals
    (time_overage_id, approval_channel, approved_by_employee_id, decision,
     rate_at_time_of_approval, note, decided_at, is_demo)
  values
    ('de000008-0000-4000-8000-000000000001', 'manual_by_staff', office_id, 'approved', 300.00,
     'מנהל המסעדה אישר בטלפון', '2026-09-14 12:02+03', true),
    ('de000008-0000-4000-8000-000000000002', 'manual_by_staff', office_id, 'rejected', 400.00,
     'הלקוח ביקש לדחות לביקור הבא', '2026-09-03 15:50+03', true);

  -- ------------------------------------------------------------------------
  -- Charges. The plan is billed in advance on the first of the month; August
  -- was paid in September. Every snapshot has the shape billing writes.
  -- ------------------------------------------------------------------------
  insert into public.charges
    (id, site_id, charge_type, source_id, amount, vat_amount, plan_snapshot, description,
     billing_period_start, billing_period_end, status, payment_method, paid_at, is_demo,
     created_at, updated_at)
  select c.id::uuid, p.site_id, 'plan_monthly', p.id, p.monthly_price,
         round(p.monthly_price * 0.18, 2),
         jsonb_build_object(
           'plan', jsonb_build_object(
             'plan_type', p.plan_type, 'visits_per_month', p.visits_per_month,
             'hours_per_visit', p.hours_per_visit::text, 'monthly_price', p.monthly_price::text,
             'min_visits_guaranteed', p.min_visits_guaranteed, 'valid_from', p.valid_from,
             'discount_notes', p.discount_notes, 'sos_hourly_rate', p.sos_hourly_rate::text),
           'source', jsonb_build_object('type', 'plan_monthly', 'id', p.id,
                                        'description', 'דמי מסלול ' || c.month_label),
           'amount', p.monthly_price::text,
           'vat_amount', round(p.monthly_price * 0.18, 2)::text,
           'billing_period', jsonb_build_object('start', c.period_start, 'end', c.period_end)),
         'דמי מסלול ' || c.month_label, c.period_start::date, c.period_end::date,
         case when c.paid is null then 'unpaid' else 'paid' end::public.charge_status,
         c.method, c.paid::timestamptz, true, c.created::timestamptz,
         coalesce(c.paid::timestamptz, c.created::timestamptz)
    from (values
      ('de000009-0000-4000-8000-000000000101', 'de000003-0000-4000-8000-000000000001', 'אוגוסט 2026',
       '2026-08-01', '2026-08-31', '2026-08-01 06:00+03', '2026-09-03 10:20+03', 'העברה בנקאית'),
      ('de000009-0000-4000-8000-000000000102', 'de000003-0000-4000-8000-000000000002', 'אוגוסט 2026',
       '2026-08-01', '2026-08-31', '2026-08-01 06:00+03', '2026-09-06 12:00+03', 'כרטיס אשראי'),
      ('de000009-0000-4000-8000-000000000103', 'de000003-0000-4000-8000-000000000003', 'אוגוסט 2026',
       '2026-08-01', '2026-08-31', '2026-08-01 06:00+03', '2026-09-06 12:05+03', 'כרטיס אשראי'),
      ('de000009-0000-4000-8000-000000000104', 'de000003-0000-4000-8000-000000000004', 'אוגוסט 2026',
       '2026-08-01', '2026-08-31', '2026-08-01 06:00+03', '2026-09-10 09:30+03', 'העברה בנקאית'),
      ('de000009-0000-4000-8000-000000000105', 'de000003-0000-4000-8000-000000000005', 'אוגוסט 2026',
       '2026-08-01', '2026-08-31', '2026-08-01 06:00+03', '2026-09-08 11:15+03', 'העברה בנקאית'),
      ('de000009-0000-4000-8000-000000000201', 'de000003-0000-4000-8000-000000000001', 'ספטמבר 2026',
       '2026-09-01', '2026-09-30', '2026-09-01 06:00+03', null, null),
      ('de000009-0000-4000-8000-000000000202', 'de000003-0000-4000-8000-000000000002', 'ספטמבר 2026',
       '2026-09-01', '2026-09-30', '2026-09-01 06:00+03', '2026-09-18 10:40+03', 'כרטיס אשראי'),
      ('de000009-0000-4000-8000-000000000203', 'de000003-0000-4000-8000-000000000003', 'ספטמבר 2026',
       '2026-09-01', '2026-09-30', '2026-09-01 06:00+03', null, null),
      ('de000009-0000-4000-8000-000000000204', 'de000003-0000-4000-8000-000000000004', 'ספטמבר 2026',
       '2026-09-01', '2026-09-30', '2026-09-01 06:00+03', null, null),
      ('de000009-0000-4000-8000-000000000205', 'de000003-0000-4000-8000-000000000005', 'ספטמבר 2026',
       '2026-09-01', '2026-09-30', '2026-09-01 06:00+03', '2026-09-15 09:45+03', 'העברה בנקאית'),
      ('de000009-0000-4000-8000-000000000206', 'de000003-0000-4000-8000-000000000006', 'ספטמבר 2026',
       '2026-09-01', '2026-09-30', '2026-09-01 06:00+03', null, null),
      ('de000009-0000-4000-8000-000000000207', 'de000003-0000-4000-8000-000000000007', 'ספטמבר 2026',
       '2026-09-01', '2026-09-30', '2026-09-01 06:00+03', null, null)
    ) as c(id, plan_id, month_label, period_start, period_end, created, paid, method)
    join public.site_plans p on p.id = c.plan_id::uuid;

  -- The calls, priced as above, the details as the billing path writes them.
  insert into public.charges
    (id, site_id, charge_type, source_id, amount, vat_amount, plan_snapshot, description,
     status, payment_method, paid_at, is_demo, created_at, updated_at)
  select c.id::uuid, s.site_id, 'sos', s.id, c.amount::numeric, round(c.amount::numeric * 0.18, 2),
         jsonb_build_object(
           'plan', jsonb_build_object(
             'plan_type', p.plan_type, 'visits_per_month', p.visits_per_month,
             'hours_per_visit', p.hours_per_visit::text, 'monthly_price', p.monthly_price::text,
             'min_visits_guaranteed', p.min_visits_guaranteed, 'valid_from', p.valid_from,
             'discount_notes', p.discount_notes, 'sos_hourly_rate', p.sos_hourly_rate::text),
           'source', jsonb_build_object(
             'type', 'sos', 'id', s.id, 'description', c.description,
             'compensation_due', s.compensation_due,
             'details', jsonb_build_object(
               'rate', c.rate, 'rate_source', c.rate_source, 'contract_terms_id', s.contract_terms_id,
               'duration_ms', (extract(epoch from (s.technician_departed_at - s.technician_arrived_at)) * 1000)::bigint,
               'extra_ms', greatest(0, (extract(epoch from (s.technician_departed_at - s.technician_arrived_at)) * 1000)::bigint - 3600000),
               'extra_amount', c.extra_amount,
               'arrived_at', s.technician_arrived_at, 'departed_at', s.technician_departed_at,
               'departure_source', s.departure_source)),
           'amount', c.amount,
           'vat_amount', round(c.amount::numeric * 0.18, 2)::text,
           'billing_period', null),
         c.description,
         case when c.paid is null then 'unpaid' else 'paid' end::public.charge_status,
         c.method, c.paid::timestamptz, true, c.created::timestamptz,
         coalesce(c.paid::timestamptz, c.created::timestamptz)
    from (values
      ('de000009-0000-4000-8000-000000000301', 'de000007-0000-4000-8000-000000000001', '533.33', '400.00', 'plan', '133.33',
       'קריאת חירום - 80 דקות מהגעה ליציאה: תעריף 400.00 לפי המסלול, כולל שעה ראשונה, ועוד 20 דקות x 400.00 לשעה = 133.33',
       '2026-09-21 08:00+03', null, null),
      ('de000009-0000-4000-8000-000000000302', 'de000007-0000-4000-8000-000000000002', '450.00', '300.00', 'plan', '150.00',
       'קריאת חירום - 90 דקות מהגעה ליציאה: תעריף 300.00 לפי המסלול, כולל שעה ראשונה, ועוד 30 דקות x 300.00 לשעה = 150.00',
       '2026-09-16 08:00+03', '2026-09-20 13:10+03', 'כרטיס אשראי'),
      ('de000009-0000-4000-8000-000000000303', 'de000007-0000-4000-8000-000000000003', '250.00', '250.00', 'plan', '0.00',
       'קריאת חירום - 60 דקות מהגעה ליציאה: תעריף 250.00 לפי המסלול, כולל שעה ראשונה',
       '2026-09-15 08:00+03', null, null),
      ('de000009-0000-4000-8000-000000000304', 'de000007-0000-4000-8000-000000000004', '750.00', '250.00', 'plan', '500.00',
       'קריאת חירום - 180 דקות מהגעה ליציאה: תעריף 250.00 לפי המסלול, כולל שעה ראשונה, ועוד 120 דקות x 250.00 לשעה = 500.00',
       '2026-09-08 08:00+03', '2026-09-14 16:20+03', 'העברה בנקאית'),
      ('de000009-0000-4000-8000-000000000305', 'de000007-0000-4000-8000-000000000005', '375.00', '250.00', 'plan', '125.00',
       'קריאת חירום - 90 דקות מהגעה ליציאה: תעריף 250.00 לפי המסלול, כולל שעה ראשונה, ועוד 30 דקות x 250.00 לשעה = 125.00',
       '2026-09-23 08:00+03', null, null),
      ('de000009-0000-4000-8000-000000000306', 'de000007-0000-4000-8000-000000000006', '1000.00', '500.00', 'contract', '500.00',
       'קריאת חירום - 120 דקות מהגעה ליציאה: תעריף 500.00 לפי תנאי החוזה של הסניף, כולל שעה ראשונה, ועוד 60 דקות x 500.00 לשעה = 500.00',
       '2026-09-18 08:00+03', '2026-09-24 11:00+03', 'העברה בנקאית'),
      ('de000009-0000-4000-8000-000000000307', 'de000007-0000-4000-8000-000000000007', '300.00', '300.00', 'plan', '0.00',
       'קריאת חירום - 30 דקות מהגעה ליציאה: תעריף 300.00 לפי המסלול, כולל שעה ראשונה',
       '2026-09-11 08:00+03', null, null)
    ) as c(id, sos_id, amount, rate, rate_source, extra_amount, description, created, paid, method)
    join public.sos_requests s on s.id = c.sos_id::uuid
    join public.site_plans p on p.site_id = s.site_id and p.valid_to is null;

  insert into public.charges
    (id, site_id, charge_type, source_id, amount, vat_amount, plan_snapshot, description,
     status, is_demo, created_at, updated_at)
  select c.id::uuid, c.site_id::uuid, c.charge_type::public.charge_type, c.source_id::uuid,
         c.amount::numeric, round(c.amount::numeric * 0.18, 2),
         jsonb_build_object(
           'plan', jsonb_build_object(
             'plan_type', p.plan_type, 'visits_per_month', p.visits_per_month,
             'hours_per_visit', p.hours_per_visit::text, 'monthly_price', p.monthly_price::text,
             'min_visits_guaranteed', p.min_visits_guaranteed, 'valid_from', p.valid_from,
             'discount_notes', p.discount_notes, 'sos_hourly_rate', p.sos_hourly_rate::text),
           'source', jsonb_build_object('type', c.charge_type, 'id', c.source_id::uuid,
                                        'description', c.description),
           'amount', c.amount,
           'vat_amount', round(c.amount::numeric * 0.18, 2)::text,
           'billing_period', null),
         c.description, 'unpaid', true, c.created::timestamptz, c.created::timestamptz
    from (values
      ('de000009-0000-4000-8000-000000000401', 'de000002-0000-4000-8000-000000000004', 'surcharge',
       'de00000d-0000-4000-8000-000000000001', '400.00', 'תוספת: פתיחת סתימת צנרת', '2026-09-23 08:05+03'),
      ('de000009-0000-4000-8000-000000000402', 'de000002-0000-4000-8000-000000000004', 'overage',
       'de000008-0000-4000-8000-000000000001', '225.00',
       'חריגת זמן: החלפת הציר והמנעול בדלת חדר הקירור דרשה פירוק של המסגרת', '2026-09-15 09:05+03')
    ) as c(id, site_id, charge_type, source_id, amount, description, created)
    join public.site_plans p on p.site_id = c.site_id::uuid and p.valid_to is null;

  -- Payments: each paid charge, in full.
  insert into public.payments (charge_id, amount, method, recorded_by_employee_id, paid_at, note, is_demo)
  select c.id, c.amount + c.vat_amount, c.payment_method, office_id, c.paid_at, null, true
    from public.charges c
   where c.is_demo and c.status = 'paid' and c.id::text like 'de000009-%';

  -- One credit, inside the charge and inside the customer's open balance.
  insert into public.credit_notes
    (id, site_id, related_charge_id, amount, reason, issued_by_employee_id, issued_at, is_demo, created_at)
  values
    ('de00000a-0000-4000-8000-000000000001', 'de000002-0000-4000-8000-000000000004',
     'de000009-0000-4000-8000-000000000204', 240.00,
     'הנחה חד-פעמית בהסכמת הבעלים: שינוי שעת הביקורים בספטמבר לבקשת ארגמן',
     owner_id, '2026-09-21 12:00+03', true, '2026-09-21 12:00+03');

  -- ------------------------------------------------------------------------
  -- A month of expenses, classified. Field crew: the technician's salary
  -- (recorded by the owner, as payroll must be), the service van and its
  -- fuel, tools. Overhead: rent, insurance, communications, bookkeeping.
  -- Direct: parts and a subcontractor, attributed to the site and visit.
  -- One fuel receipt was typed wrong and corrected - both rows stay.
  -- ------------------------------------------------------------------------
  insert into public.expenses
    (id, category_id, date, amount, description, recorded_by_employee_id, cost_class, fixed_kind,
     site_id, visit_id, is_demo, created_at, updated_at)
  select v.id::uuid, v.category_id, v.day::date, v.amount::numeric, v.description, v.recorded_by,
         v.cost_class::public.expense_cost_class, v.fixed_kind::public.expense_fixed_kind,
         v.site_id::uuid, v.visit_id::uuid, true, v.at::timestamptz, v.at::timestamptz
    from (values
      ('de00000b-0000-4000-8000-000000000001', cat_payroll, '2026-09-09', '7900.00',
       'שכר טכנאי - ספטמבר', owner_id, 'fixed', 'field_crew', null, null, '2026-09-09 18:00+03'),
      ('de00000b-0000-4000-8000-000000000002', cat_vehicle, '2026-09-01', '1850.00',
       'ליסינג רכב שירות - ספטמבר', office_id, 'fixed', 'field_crew', null, null, '2026-09-01 09:10+03'),
      ('de00000b-0000-4000-8000-000000000003', cat_vehicle, '2026-09-06', '620.00',
       'תדלוק רכב השירות', office_id, 'fixed', 'field_crew', null, null, '2026-09-06 17:30+03'),
      ('de00000b-0000-4000-8000-000000000004', cat_vehicle, '2026-09-15', '540.00',
       'תדלוק רכב השירות', office_id, 'fixed', 'field_crew', null, null, '2026-09-15 17:40+03'),
      ('de00000b-0000-4000-8000-000000000005', cat_vehicle, '2026-09-22', '480.00',
       'תדלוק רכב השירות', office_id, 'fixed', 'field_crew', null, null, '2026-09-22 19:05+03'),
      ('de00000b-0000-4000-8000-000000000006', cat_equipment, '2026-09-11', '390.00',
       'סט מפתחות ומברגה נטענת', office_id, 'fixed', 'field_crew', null, null, '2026-09-11 12:15+03'),
      ('de00000b-0000-4000-8000-000000000007', cat_rent, '2026-09-01', '3400.00',
       'שכירות משרד ומחסן - ספטמבר', owner_id, 'fixed', 'overhead', null, null, '2026-09-01 09:00+03'),
      ('de00000b-0000-4000-8000-000000000008', cat_insurance, '2026-09-01', '780.00',
       'ביטוח אחריות מקצועית - תשלום חודשי', office_id, 'fixed', 'overhead', null, null, '2026-09-01 09:20+03'),
      ('de00000b-0000-4000-8000-000000000009', cat_telecom, '2026-09-05', '390.00',
       'טלפונים ואינטרנט - ספטמבר', office_id, 'fixed', 'overhead', null, null, '2026-09-05 10:00+03'),
      ('de00000b-0000-4000-8000-000000000010', cat_other, '2026-09-12', '1100.00',
       'הנהלת חשבונות - ספטמבר', owner_id, 'fixed', 'overhead', null, null, '2026-09-12 11:00+03'),
      ('de00000b-0000-4000-8000-000000000011', cat_parts, '2026-09-17', '380.00',
       'ברז פרח לבר ואביזרי חיבור', office_id, 'direct', null,
       'de000002-0000-4000-8000-000000000002', 'de000005-0000-4000-8000-000000000004', '2026-09-17 17:00+03'),
      ('de00000b-0000-4000-8000-000000000012', cat_parts, '2026-09-08', '240.00',
       'סיליקון וחומרי איטום - חדר 214', office_id, 'direct', null,
       'de000002-0000-4000-8000-000000000005', 'de000005-0000-4000-8000-000000000015', '2026-09-08 15:00+03'),
      ('de00000b-0000-4000-8000-000000000013', cat_parts, '2026-09-14', '460.00',
       'ציר ומנעול לדלת חדר קירור', office_id, 'direct', null,
       'de000002-0000-4000-8000-000000000004', 'de000005-0000-4000-8000-000000000011', '2026-09-14 15:30+03'),
      ('de00000b-0000-4000-8000-000000000014', cat_parts, '2026-09-22', '180.00',
       'נורות LED לחלל האפייה', office_id, 'direct', null,
       'de000002-0000-4000-8000-000000000001', 'de000005-0000-4000-8000-000000000002', '2026-09-22 10:00+03'),
      ('de00000b-0000-4000-8000-000000000015', cat_subcontract, '2026-09-22', '650.00',
       'ביובית - שאיבת קו הניקוז הראשי', office_id, 'direct', null,
       'de000002-0000-4000-8000-000000000004', null, '2026-09-22 20:10+03')
    ) as v(id, category_id, day, amount, description, recorded_by, cost_class, fixed_kind,
           site_id, visit_id, at);

  -- The correction: the receipt said 450, not 540. Written by who recorded it.
  insert into public.expenses
    (id, category_id, date, amount, description, recorded_by_employee_id, cost_class, fixed_kind,
     corrects_expense_id, correction_reason, is_demo, created_at, updated_at)
  values
    ('de00000b-0000-4000-8000-000000000016', cat_vehicle, '2026-09-15', 450.00, 'תדלוק רכב השירות',
     office_id, 'fixed', 'field_crew', 'de00000b-0000-4000-8000-000000000004',
     'הוקלד סכום שגוי; לפי הקבלה 450', true, '2026-09-16 09:05+03', '2026-09-16 09:05+03');

  -- ------------------------------------------------------------------------
  -- Leads at every stage; two won and converted into customers 5 and 6.
  -- No phone numbers and no addresses: nobody real can be reached from them.
  -- ------------------------------------------------------------------------
  insert into public.leads
    (id, business_name, contact_name, service_area, source, notes, assigned_employee_id, stage,
     next_follow_up_at, lost_reason, won_at, lost_at, converted_customer_id, converted_site_id,
     converted_at, created_by_employee_id, is_demo, created_at, updated_at)
  select v.id::uuid, v.business_name, v.contact_name, v.area, v.source::public.lead_source, v.notes,
         office_id, v.stage::public.lead_stage, v.follow_up::timestamptz, v.lost_reason,
         v.won::timestamptz, v.lost::timestamptz, v.customer_id::uuid, v.site_id::uuid,
         v.converted::timestamptz, v.created_by, true, v.created::timestamptz,
         coalesce(v.converted::timestamptz, v.lost::timestamptz, v.created::timestamptz)
    from (values
      ('de00000c-0000-4000-8000-000000000001', 'סופרמרקט השכונה', 'רמי', 'גוש דן', 'referral',
       'הגיע בהמלצה של מאפיית השדה', 'won', null, null, '2026-08-27 14:00+03', null,
       'de000001-0000-4000-8000-000000000005', 'de000002-0000-4000-8000-000000000006',
       '2026-08-28 10:15+03', owner_id, '2026-08-12 09:30+03'),
      ('de00000c-0000-4000-8000-000000000002', 'חדר כושר פולס', 'מיכל', 'גוש דן', 'website',
       'פנייה מהאתר; מחפשים אחזקה שוטפת לשני חדרי הלבשה', 'won', null, null, '2026-08-30 12:00+03', null,
       'de000001-0000-4000-8000-000000000006', 'de000002-0000-4000-8000-000000000007',
       '2026-08-31 16:45+03', office_id, '2026-08-18 11:10+03'),
      ('de00000c-0000-4000-8000-000000000003', 'בית קפה נחת', 'יעל', 'גוש דן', 'whatsapp',
       'שאלה על מחיר המסלול הבסיסי', 'new', '2026-09-28 10:00+03', null, null, null,
       null, null, null, office_id, '2026-09-24 20:15+03'),
      ('de00000c-0000-4000-8000-000000000004', 'מסעדת אדמה', 'אלון', 'ירושלים', 'phone',
       'שלושה סניפים; רוצים קודם לנסות סניף אחד', 'contacted', '2026-09-29 11:00+03', null, null, null,
       null, null, null, office_id, '2026-09-16 13:40+03'),
      ('de00000c-0000-4000-8000-000000000005', 'אולמי רימון', 'שרון', 'השרון', 'outbound',
       'אולם אירועים; תיאום סיור בשטח', 'visit_meeting', '2026-09-30 16:00+03', null, null, null,
       null, null, null, owner_id, '2026-09-09 10:00+03'),
      ('de00000c-0000-4000-8000-000000000006', 'פיצריה נאפולי', 'דני', 'גוש דן', 'referral',
       'הצעת מחיר נשלחה למסלול דו חודשי', 'quote_sent', '2026-09-28 12:00+03', null, null, null,
       null, null, null, office_id, '2026-09-02 15:20+03'),
      ('de00000c-0000-4000-8000-000000000007', 'מעדניית כרמל', 'נועה', 'גוש דן', 'phone',
       'מבקשים הנחה על התחייבות שנתית', 'negotiation', '2026-09-29 09:30+03', null, null, null,
       null, null, null, owner_id, '2026-08-26 10:45+03'),
      ('de00000c-0000-4000-8000-000000000008', 'גלידריה קרם', 'עומר', 'השרון', 'website',
       null, 'lost', null, 'בחרו בספק אחר, בעיקר בגלל המחיר', null, '2026-09-11 17:00+03',
       null, null, null, office_id, '2026-08-20 09:15+03')
    ) as v(id, business_name, contact_name, area, source, notes, stage, follow_up, lost_reason,
           won, lost, customer_id, site_id, converted, created_by, created);

  insert into public.lead_activities
    (lead_id, activity_type, actor_employee_id, body, previous_value, new_value, occurred_at, is_demo)
  select l.id, a.activity_type::public.lead_activity_type, a.actor, a.body, a.previous_value::jsonb,
         a.new_value::jsonb, a.at::timestamptz, true
    from (values
      ('de00000c-0000-4000-8000-000000000001', 'created', owner_id, null, null,
       '{"business_name": "סופרמרקט השכונה", "source": "referral"}', '2026-08-12 09:30+03'),
      ('de00000c-0000-4000-8000-000000000001', 'call_logged', owner_id, 'מעוניין במסלול בסיס לסניף אחד',
       null, '{"outcome": "answered"}', '2026-08-13 10:05+03'),
      ('de00000c-0000-4000-8000-000000000001', 'stage_changed', owner_id, null,
       '{"stage": "new"}', '{"stage": "visit_meeting"}', '2026-08-13 10:10+03'),
      ('de00000c-0000-4000-8000-000000000001', 'note_added', owner_id,
       'סיור בסניף: דלתות חדר קירור, עגלות, תאורה. מתאים למסלול בסיס.', null, null, '2026-08-20 12:30+03'),
      ('de00000c-0000-4000-8000-000000000001', 'won', owner_id, 'חתם על מסלול בסיס מ-1/9',
       '{"stage": "visit_meeting"}', '{"stage": "won"}', '2026-08-27 14:00+03'),
      ('de00000c-0000-4000-8000-000000000001', 'converted', owner_id, null, null,
       '{"customer_id": "de000001-0000-4000-8000-000000000005", "site_id": "de000002-0000-4000-8000-000000000006", "linked_quotes": 0}',
       '2026-08-28 10:15+03'),
      ('de00000c-0000-4000-8000-000000000002', 'created', office_id, null, null,
       '{"business_name": "חדר כושר פולס", "source": "website"}', '2026-08-18 11:10+03'),
      ('de00000c-0000-4000-8000-000000000002', 'call_logged', office_id, null,
       null, '{"outcome": "no_answer"}', '2026-08-18 15:00+03'),
      ('de00000c-0000-4000-8000-000000000002', 'call_logged', office_id, 'ביקשה הצעה למסלול דו חודשי',
       null, '{"outcome": "answered"}', '2026-08-19 09:40+03'),
      ('de00000c-0000-4000-8000-000000000002', 'stage_changed', office_id, null,
       '{"stage": "new"}', '{"stage": "quote_sent"}', '2026-08-19 10:00+03'),
      ('de00000c-0000-4000-8000-000000000002', 'won', owner_id, null,
       '{"stage": "quote_sent"}', '{"stage": "won"}', '2026-08-30 12:00+03'),
      ('de00000c-0000-4000-8000-000000000002', 'converted', owner_id, null, null,
       '{"customer_id": "de000001-0000-4000-8000-000000000006", "site_id": "de000002-0000-4000-8000-000000000007", "linked_quotes": 0}',
       '2026-08-31 16:45+03'),
      ('de00000c-0000-4000-8000-000000000003', 'created', office_id, null, null,
       '{"business_name": "בית קפה נחת", "source": "whatsapp"}', '2026-09-24 20:15+03'),
      ('de00000c-0000-4000-8000-000000000003', 'follow_up_scheduled', office_id, null, null,
       '{"next_follow_up_at": "2026-09-28T07:00:00.000Z"}', '2026-09-24 20:20+03'),
      ('de00000c-0000-4000-8000-000000000004', 'created', office_id, null, null,
       '{"business_name": "מסעדת אדמה", "source": "phone"}', '2026-09-16 13:40+03'),
      ('de00000c-0000-4000-8000-000000000004', 'stage_changed', office_id, 'שיחה ראשונה, ישלחו רשימת תקלות',
       '{"stage": "new"}', '{"stage": "contacted"}', '2026-09-16 13:50+03'),
      ('de00000c-0000-4000-8000-000000000005', 'created', owner_id, null, null,
       '{"business_name": "אולמי רימון", "source": "outbound"}', '2026-09-09 10:00+03'),
      ('de00000c-0000-4000-8000-000000000005', 'stage_changed', owner_id, null,
       '{"stage": "new"}', '{"stage": "visit_meeting"}', '2026-09-21 12:00+03'),
      ('de00000c-0000-4000-8000-000000000005', 'note_added', owner_id,
       'לתאם סיור אחרי החגים, כולל המטבח והחצר.', null, null, '2026-09-21 12:05+03'),
      ('de00000c-0000-4000-8000-000000000006', 'created', office_id, null, null,
       '{"business_name": "פיצריה נאפולי", "source": "referral"}', '2026-09-02 15:20+03'),
      ('de00000c-0000-4000-8000-000000000006', 'stage_changed', office_id, 'הצעה למסלול דו חודשי, 1,600 לחודש',
       '{"stage": "new"}', '{"stage": "quote_sent"}', '2026-09-18 11:00+03'),
      ('de00000c-0000-4000-8000-000000000007', 'created', owner_id, null, null,
       '{"business_name": "מעדניית כרמל", "source": "phone"}', '2026-08-26 10:45+03'),
      ('de00000c-0000-4000-8000-000000000007', 'stage_changed', owner_id, null,
       '{"stage": "new"}', '{"stage": "negotiation"}', '2026-09-15 16:00+03'),
      ('de00000c-0000-4000-8000-000000000007', 'note_added', owner_id,
       'מבקשים 10% הנחה תמורת התחייבות לשנה. לבדוק מול המחירון.', null, null, '2026-09-15 16:05+03'),
      ('de00000c-0000-4000-8000-000000000008', 'created', office_id, null, null,
       '{"business_name": "גלידריה קרם", "source": "website"}', '2026-08-20 09:15+03'),
      ('de00000c-0000-4000-8000-000000000008', 'lost', office_id, null,
       '{"stage": "quote_sent"}', '{"stage": "lost", "lost_reason": "בחרו בספק אחר, בעיקר בגלל המחיר"}',
       '2026-09-11 17:00+03')
    ) as a(lead_id, activity_type, actor, body, previous_value, new_value, at)
    join public.leads l on l.id = a.lead_id::uuid;

  raise notice 'demonstration month: loaded';
end
$demo$;
