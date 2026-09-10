-- ARGAMAN — the SOS journal names a manual assignment as what it is.
--
-- STATE_MACHINES.md section 3 (the frozen decision on a site with no previous
-- technician) has the office route an unassigned request by hand through
-- POST /sos/:id/assign. The journal recorded that as `created`, which was the
-- only value that fitted — and a timeline that says a call was opened twice is
-- a timeline somebody will misread. Doc 2 section 8 keeps this table as a
-- history a person reads back, so assignment is its own event.
--
-- Additive: one enum value appended, no existing row changes meaning. ERD.md
-- section 6 carries the amended list.

alter type public.sos_event_type add value if not exists 'assigned';
