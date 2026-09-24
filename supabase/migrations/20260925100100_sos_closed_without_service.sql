-- ARGAMAN - "closed administratively without service" is not "resolved"
-- (owner instruction 2026-09-24, DECISIONS.md section 33).
--
-- A call nobody reached, closed as resolved, reports work that was never
-- done. It now ends in its own state, with the reason, who closed it and
-- when, and whether the arrival target had already been missed - the breach
-- stays on the record. Nothing here invents an arrival, a working time or a
-- charge: billing reads 'resolved' only.

alter table public.sos_requests
  add column if not exists closed_at timestamptz,
  add column if not exists closure_reason text,
  add column if not exists arrival_target_missed boolean;

comment on column public.sos_requests.closed_at is
  'When management (or the handler) closed the call without service. Null otherwise.';
comment on column public.sos_requests.closure_reason is
  'The required reason for closing without service; also the journal line of the closure.';
comment on column public.sos_requests.arrival_target_missed is
  'Recorded at closure without service: the arrival target had passed with no arrival (or the arrival was late). Kept so the breach is not lost with the call.';

-- The handler rule: a call that is not open has a handler, or - only when it
-- was closed without service - the person who closed it.
alter table public.sos_requests drop constraint if exists sos_requests_claimed_has_handler;
alter table public.sos_requests add constraint sos_requests_claimed_has_handler check (
  status = 'open'
  or claimed_by_employee_id is not null
  or escalated_to_employee_id is not null
  or (status = 'closed_without_service' and closed_by_employee_id is not null)
);

alter table public.sos_requests drop constraint if exists sos_requests_closed_has_record;
alter table public.sos_requests add constraint sos_requests_closed_has_record check (
  status <> 'closed_without_service'
  or (
    closed_at is not null
    and closed_by_employee_id is not null
    and closure_reason is not null
    and length(btrim(closure_reason)) > 0
  )
);

-- Calls already closed through POST /sos/:id/close between 2026-09-24 and this
-- migration ended as 'resolved'. They were closures without service, so they
-- move to the state that says so. Their resolved_at is kept (nothing is
-- erased); closed_at takes the same instant, the reason is the journal line
-- written at the time, and the breach is computed from the recorded times.
update public.sos_requests s
   set status = 'closed_without_service',
       closed_at = coalesce(s.resolved_at, s.updated_at),
       closure_reason = coalesce(
         (select l.detail from public.sos_escalation_log l
           where l.sos_request_id = s.id and l.event_type = 'resolved' and l.detail is not null
           order by l.occurred_at desc limit 1),
         'נסגרה מנהלית לפני 25.09.2026 (הסיבה לא נמצאה ביומן)'
       ),
       arrival_target_missed = (
         (s.technician_arrived_at is null and coalesce(s.resolved_at, s.updated_at) > s.arrival_target_at)
         or s.technician_arrived_at > s.arrival_target_at
       )
 where s.status = 'resolved'
   and s.closed_by_employee_id is not null;

-- The journal says so, in a new line; the old line stays as it was written.
insert into public.sos_escalation_log
  (sos_request_id, event_type, actor_employee_id, previous_state, new_state, detail, occurred_at)
select s.id, 'closed_without_service', s.closed_by_employee_id, 'resolved', 'closed_without_service',
       'סווגה מחדש: נסגרה מנהלית ללא ביצוע (לא "טופלה")', now()
  from public.sos_requests s
 where s.status = 'closed_without_service'
   and not exists (
     select 1 from public.sos_escalation_log l
      where l.sos_request_id = s.id and l.event_type = 'closed_without_service'
   );
