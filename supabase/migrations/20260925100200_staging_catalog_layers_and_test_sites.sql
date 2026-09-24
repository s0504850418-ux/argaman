-- ARGAMAN - three layers kept apart on a database the old seed built
-- (owner instruction 2026-09-24).
--
--   the approved price list  - what Argaman sells       (plan_templates, active)
--   a site's terms           - what was agreed with it  (site_plans, versioned)
--   test data                - marked records, not policy
--
-- Migration 20260924100000 rewrote the four invented seed templates in place
-- into the real price list. That left the old site plans - still 4 x 3h x 3,200
-- and the like - pointing at rows that now read "שירות שבועי", which mixes the
-- layers. This migration:
--
--   1. puts the invented packages back as their own templates, inactive and
--      named as test data, and points the old site plans at them again. Only
--      the "based on" pointer moves; no term, date or charge changes;
--   2. moves the two test sites that sit on the invented 3,200 package to the
--      real "שירות שבועי" through the ordinary versioning path: the current
--      version ends on 2026-10-01 and a new one starts that day. History and
--      every issued charge stay as they are. The downgrade rule of the API is
--      not bypassed for anybody: this is a one-time correction of test data,
--      recorded in the version's change reason;
--   3. marks the two seed customers as test data.
--
-- Every statement is keyed on the seed's fixed ids AND the invented figures,
-- so on Production - or on a database seeded after the price list - it
-- matches nothing.

-- 1a. The invented packages, as inactive test templates.
insert into public.plan_templates
  (id, name, visits_per_month, hours_per_visit, monthly_price, sos_hourly_rate, is_active)
select v.id::uuid, v.name, v.visits, v.hours, v.price, v.sos, false
  from (values
    ('29000000-0000-4000-8000-000000000001', 'נתוני בדיקה: בסיסי (מחירון שבוטל)', 1, 3.00, 900.00, 400.00),
    ('29000000-0000-4000-8000-000000000002', 'נתוני בדיקה: סטנדרט (מחירון שבוטל)', 2, 3.00, 1700.00, 400.00),
    ('29000000-0000-4000-8000-000000000003', 'נתוני בדיקה: מורחב (מחירון שבוטל)', 4, 3.00, 3200.00, 300.00),
    ('29000000-0000-4000-8000-000000000004', 'נתוני בדיקה: פרימיום (מחירון שבוטל)', 8, 4.00, 6000.00, 200.00)
  ) as v(id, name, visits, hours, price, sos)
 where exists (
   select 1 from public.site_plans
    where id in ('60000000-0000-4000-8000-000000000001', '60000000-0000-4000-8000-000000000002',
                 '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000004')
      and monthly_price in (3200.00, 1700.00, 850.00)
 )
on conflict (id) do nothing;

-- 1b. The old site plans point at the package they were actually made from.
update public.site_plans set based_on_template_id = '29000000-0000-4000-8000-000000000003'
 where id in ('60000000-0000-4000-8000-000000000001', '60000000-0000-4000-8000-000000000003')
   and monthly_price = 3200.00
   and exists (select 1 from public.plan_templates where id = '29000000-0000-4000-8000-000000000003');

update public.site_plans set based_on_template_id = '29000000-0000-4000-8000-000000000002'
 where ((id = '60000000-0000-4000-8000-000000000002' and monthly_price = 1700.00)
     or (id = '60000000-0000-4000-8000-000000000004' and monthly_price = 850.00))
   and exists (select 1 from public.plan_templates where id = '29000000-0000-4000-8000-000000000002');

-- 2a. The current 3,200 versions of the two test sites end on 2026-10-01.
update public.site_plans
   set valid_to = '2026-10-01'
 where id in ('60000000-0000-4000-8000-000000000001', '60000000-0000-4000-8000-000000000003')
   and monthly_price = 3200.00
   and valid_to is null
   and valid_from < '2026-10-01';

-- 2b. The new version: "שירות שבועי" from the approved price list, from 2026-10-01.
insert into public.site_plans
  (id, site_id, based_on_template_id, plan_type, visits_per_month, hours_per_visit,
   monthly_price, sos_hourly_rate, min_visits_guaranteed, valid_from, valid_to,
   change_reason, created_by)
select n.new_id::uuid, old.site_id, '20000000-0000-4000-8000-000000000003', 'standard',
       4, 2.00, 2400.00, 250.00, null, '2026-10-01', null,
       'נתוני בדיקה: מעבר למחירון המאושר, שירות שבועי (תיקון נתונים חד-פעמי, 24.09.2026)',
       old.created_by
  from (values
    ('60000000-0000-4000-8000-000000000001', '61000000-0000-4000-8000-000000000001'),
    ('60000000-0000-4000-8000-000000000003', '61000000-0000-4000-8000-000000000003')
  ) as n(old_id, new_id)
  join public.site_plans old on old.id = n.old_id::uuid
 where old.monthly_price = 3200.00
   and old.valid_to = '2026-10-01'
   and exists (select 1 from public.plan_templates where id = '20000000-0000-4000-8000-000000000003')
on conflict (id) do nothing;

-- 2c. The cadence carries over to the new version, at the new two-hour visit.
insert into public.recurring_visit_patterns
  (site_plan_id, frequency, day_of_week, start_time_local, duration_minutes,
   anchor_date, interval_days, active)
select n.new_id::uuid, p.frequency, p.day_of_week, p.start_time_local, 120,
       p.anchor_date, p.interval_days, p.active
  from (values
    ('60000000-0000-4000-8000-000000000001', '61000000-0000-4000-8000-000000000001'),
    ('60000000-0000-4000-8000-000000000003', '61000000-0000-4000-8000-000000000003')
  ) as n(old_id, new_id)
  join public.recurring_visit_patterns p
    on p.site_plan_id = n.old_id::uuid and p.deleted_at is null and p.active
 where exists (select 1 from public.site_plans where id = n.new_id::uuid)
   and not exists (
     select 1 from public.recurring_visit_patterns q where q.site_plan_id = n.new_id::uuid
   );

-- 2d. Future visits the old version generated for dates it no longer covers are
--     withdrawn - scheduled, generated, no ticket - exactly as a plan change
--     through the API does. The daily roll writes the new version's visits.
update public.visits v
   set status = 'cancelled', cancelled_at = now(),
       cancelled_reason = 'שינוי מסלול (תיקון נתוני בדיקה)'
 where v.site_plan_id in ('60000000-0000-4000-8000-000000000001', '60000000-0000-4000-8000-000000000003')
   and v.status = 'scheduled'
   and v.generated_from_pattern_id is not null
   and v.scheduled_date >= '2026-10-01'
   and not exists (select 1 from public.tickets t where t.visit_id = v.id and t.deleted_at is null)
   and exists (select 1 from public.site_plans where id = '61000000-0000-4000-8000-000000000001');

-- 3. The two seed customers say what they are.
update public.customers
   set notes = case when notes is null or btrim(notes) = '' then 'נתוני בדיקה (seed) - לא לקוח אמיתי.'
                    else notes || chr(10) || 'נתוני בדיקה (seed) - לא לקוח אמיתי.' end
 where id in ('30000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000002')
   and (notes is null or notes not like '%נתוני בדיקה%')
   and exists (select 1 from public.plan_templates where id = '29000000-0000-4000-8000-000000000001');
