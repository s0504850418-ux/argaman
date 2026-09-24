-- ARGAMAN — the plan catalog becomes the business's own price list.
--
-- Data only; no schema change.
--
-- The seed shipped four invented packages (בסיסי / סטנדרט / מורחב / פרימיום)
-- and Staging was built from it, so its catalog offers terms the business has
-- never sold. The owner's price list of 2026-09-24, every price before VAT:
--
--   שירות בסיס      2 visits a month   1 hour    1,000   SOS 400
--   שירות דו חודשי  2 visits a month   2 hours   1,600   SOS 300
--   שירות שבועי     4 visits a month   2 hours   2,400   SOS 250
--   שירות מקצועי    4 visits a month   4 hours   4,400   SOS 200
--
-- Every update is keyed on the seed's fixed id AND the invented name it still
-- carries, so it touches only a row the old seed wrote and nobody has edited
-- since. On a database the seed never ran on — Production — it matches nothing.
--
-- Only `plan_templates` changes. A site plan snapshots its terms from a
-- template and is never edited in place (ERD.md §3), and a charge snapshots
-- the plan, so the sites and charges already made from the old catalog keep
-- the terms they were made with.

update public.plan_templates
   set name = 'שירות בסיס', visits_per_month = 2, hours_per_visit = 1.00,
       monthly_price = 1000.00, sos_hourly_rate = 400.00
 where id = '20000000-0000-4000-8000-000000000001' and name = 'בסיסי';

update public.plan_templates
   set name = 'שירות דו חודשי', visits_per_month = 2, hours_per_visit = 2.00,
       monthly_price = 1600.00, sos_hourly_rate = 300.00
 where id = '20000000-0000-4000-8000-000000000002' and name = 'סטנדרט';

update public.plan_templates
   set name = 'שירות שבועי', visits_per_month = 4, hours_per_visit = 2.00,
       monthly_price = 2400.00, sos_hourly_rate = 250.00
 where id = '20000000-0000-4000-8000-000000000003' and name = 'מורחב';

update public.plan_templates
   set name = 'שירות מקצועי', visits_per_month = 4, hours_per_visit = 4.00,
       monthly_price = 4400.00, sos_hourly_rate = 200.00
 where id = '20000000-0000-4000-8000-000000000004' and name = 'פרימיום';
