-- ARGAMAN - a lead's timeline records a telephone call (owner instruction 8, 2026-09-24).
--
-- The business works from private mobile phones and has no switchboard, so
-- nothing is integrated: the person who rang presses "תיעוד שיחה" on the lead
-- and says how it went - answered, no answer, call me back - with an optional
-- line of note. The time is the server's. One new activity type; the outcome
-- travels in new_value, the note in body, exactly as the other entries do.

alter type public.lead_activity_type add value if not exists 'call_logged';
