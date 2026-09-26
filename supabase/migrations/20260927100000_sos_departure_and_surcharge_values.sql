-- ARGAMAN — enum values used by the migrations that follow (2026-09-27).
--
-- Postgres refuses to use an enum value in the transaction that added it, so
-- the values come first, alone, as 20260925100000 did for
-- `closed_without_service`.
--
--   charge_type 'surcharge'      a fixed-price addition the customer approved
--                                before the work (DECISIONS.md section 40)
--   sos_event_type 'departed'    the technician signed their departure
--                                (DECISIONS.md section 39)
--   sos_event_type 'billing_decided'  management decided a call closed with
--                                no departure (DECISIONS.md section 39)

alter type public.charge_type add value if not exists 'surcharge';
alter type public.sos_event_type add value if not exists 'departed';
alter type public.sos_event_type add value if not exists 'billing_decided';
