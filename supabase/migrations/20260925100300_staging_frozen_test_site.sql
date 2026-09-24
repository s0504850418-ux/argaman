-- ARGAMAN - the frozen test site onto the real price list (owner decision,
-- 2026-09-24, second message).
--
-- The seed's third site sits on a frozen plan of 850: half of the invented
-- 1,700 "סטנדרט" package (2 visits x 3 hours). As with the two sites moved by
-- 20260925100200, it moves through the ordinary versioning path: the frozen
-- version ends on 2026-10-01 and a new one starts that day, and nothing
-- earlier is touched.
--
-- The real package it moves to is "שירות דו חודשי" (2 visits x 2 hours,
-- 1,600, SOS fee 300) - the approved package with the same two visits a month.
-- The freeze is derived from it with the confirmed defaults the API applies
-- (defaultFreezeTerms): half the price, 800, and two visits guaranteed; the
-- visits, hours and SOS fee are the package's.
--
-- Keyed on the seed's ids and the invented 850, so it is a no-op on
-- Production and on a database seeded with the real price list.

update public.site_plans
   set valid_to = '2026-10-01'
 where id = '60000000-0000-4000-8000-000000000004'
   and monthly_price = 850.00
   and plan_type = 'frozen'
   and valid_to is null
   and valid_from < '2026-10-01';

insert into public.site_plans
  (id, site_id, based_on_template_id, plan_type, visits_per_month, hours_per_visit,
   monthly_price, sos_hourly_rate, min_visits_guaranteed, valid_from, valid_to,
   change_reason, created_by)
select '61000000-0000-4000-8000-000000000004', old.site_id,
       '20000000-0000-4000-8000-000000000002', 'frozen', 2, 2.00, 800.00, 300.00, 2,
       '2026-10-01', null,
       'נתוני בדיקה: מעבר למחירון המאושר, שירות דו חודשי מוקפא (תיקון נתונים חד-פעמי, 24.09.2026)',
       old.created_by
  from public.site_plans old
 where old.id = '60000000-0000-4000-8000-000000000004'
   and old.monthly_price = 850.00
   and old.valid_to = '2026-10-01'
   and exists (select 1 from public.plan_templates where id = '20000000-0000-4000-8000-000000000002')
on conflict (id) do nothing;

insert into public.recurring_visit_patterns
  (site_plan_id, frequency, day_of_week, start_time_local, duration_minutes,
   anchor_date, interval_days, active)
select '61000000-0000-4000-8000-000000000004', p.frequency, p.day_of_week, p.start_time_local,
       120, p.anchor_date, p.interval_days, p.active
  from public.recurring_visit_patterns p
 where p.site_plan_id = '60000000-0000-4000-8000-000000000004'
   and p.deleted_at is null and p.active
   and exists (select 1 from public.site_plans where id = '61000000-0000-4000-8000-000000000004')
   and not exists (
     select 1 from public.recurring_visit_patterns q
      where q.site_plan_id = '61000000-0000-4000-8000-000000000004'
   );

update public.visits v
   set status = 'cancelled', cancelled_at = now(),
       cancelled_reason = 'שינוי מסלול (תיקון נתוני בדיקה)'
 where v.site_plan_id = '60000000-0000-4000-8000-000000000004'
   and v.status = 'scheduled'
   and v.generated_from_pattern_id is not null
   and v.scheduled_date >= '2026-10-01'
   and not exists (select 1 from public.tickets t where t.visit_id = v.id and t.deleted_at is null)
   and exists (select 1 from public.site_plans where id = '61000000-0000-4000-8000-000000000004');
