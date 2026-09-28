-- ARGAMAN - "אשדןד" is "אשדוד" (release-gates round, 2026-09-27).
--
-- On Staging the site "נטו סירחון אשדוד" (3e0a4b6e-676b-497c-8295-213c2f400098)
-- was saved with service_area 'אשדןד' - a nun-sofit typed for a vav. Service
-- areas are read from the records that carry them (server-core
-- service-areas.ts: there is no table of areas), so the typo was offered in
-- every area dropdown as an area of its own, beside the real one.
--
-- Guarded by the value itself: a row is touched only where it holds exactly
-- the typo (ignoring surrounding spaces), on a site or on a lead. Anywhere the
-- typo is absent - Production, a fresh database, a second run - this changes
-- nothing. No other spelling is touched; "אשדוד" itself is left as it is.

update public.sites
   set service_area = 'אשדוד'
 where btrim(service_area) = 'אשדןד';

update public.leads
   set service_area = 'אשדוד'
 where btrim(service_area) = 'אשדןד';
