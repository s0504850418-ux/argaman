-- ARGAMAN - a separate end state for an SOS closed by management without
-- service (owner instruction 2026-09-24, DECISIONS.md section 33).
--
-- Enum values only. Postgres will not use a value added by ALTER TYPE inside
-- the transaction that adds it, so the columns, the constraint and the data
-- that use these values are in the next migration.

alter type public.sos_status add value if not exists 'closed_without_service';
alter type public.sos_event_type add value if not exists 'closed_without_service';
