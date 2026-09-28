-- rollback-of: 20260927400000_staging_ashdod_service_area.sql
-- policy: forward-fix-only
-- reason: a typo correction is not undone - putting the typo back would offer a second, misspelt service area in every area list again, and the update kept no record of which rows it changed, so the corrected rows cannot be told apart from rows that were always spelled right
--
-- ARGAMAN - the down script of the Ashdod service-area correction
-- (2026-09-27).
--
-- The migration rewrote sites.service_area and leads.service_area from the
-- typo to the correct spelling wherever the typo stood. Nothing was dropped
-- or added, and nothing records which rows it touched. There is no inverse
-- that is both possible and wanted: re-introducing the typo is the fault the
-- migration fixed. If the correction itself turns out wrong, the fix is a new
-- migration that writes the value that is wanted (docs/RELEASE.md section
-- 3.8).
--
-- Run by mistake, this raises and changes nothing.

do $refuse$
begin
  raise exception
    'rollback of 20260927400000 refused: forward-fix only. A typo correction is not undone; write a new migration if another value is wanted.';
end
$refuse$;
