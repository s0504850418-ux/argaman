-- ARGAMAN - closure evidence: a photo OR a closing note (round 2c, part D.7,
-- owner decision 2026-09-30).
--
-- STATE_MACHINES.md section 1 required an "after" photo to close a ticket as
-- done. The owner widened the rule: a non-empty closing note is evidence too.
-- The shared evaluator (business-rules, evaluateTicketTransition) already
-- accepts either; this migration brings the database backstop into line by
-- replacing ONLY the function public.enforce_ticket_completion_photo()
-- (original in 20260909100400_tickets.sql). The trigger
-- tickets_require_completion_photo on public.tickets is untouched and keeps
-- calling it.
--
-- How the note is seen from a BEFORE UPDATE trigger: the API writes the
-- ticket_status_history row (with the note) BEFORE the status update, inside
-- the same transaction. A query inside the trigger sees rows the current
-- transaction has already inserted, and the row is tied to THIS closure by
-- its transaction id: h.xmin = pg_current_xact_id()::xid. A note written by
-- an earlier closure attempt (a different transaction) does not count -- the
-- evidence must accompany the update it excuses.

create or replace function public.enforce_ticket_completion_photo()
returns trigger
language plpgsql
as $$
begin
  if new.status = 'done' and old.status is distinct from 'done' then
    if not exists (
      select 1
        from public.ticket_attachments
       where ticket_id = new.id
         and tag = 'after'
         and deleted_at is null
         and upload_status <> 'failed'
    ) and not exists (
      -- A non-empty note on this transaction's own history row for the move
      -- to done: the closing summary the owner accepts instead of a photo.
      select 1
        from public.ticket_status_history h
       where h.ticket_id = new.id
         and h.to_status = 'done'
         and length(btrim(coalesce(h.note, ''))) > 0
         and h.xmin = pg_current_xact_id()::xid
    ) then
      raise exception
        'Ticket % cannot be completed without an "after" photo attachment or a non-empty closing note.', new.id
        using errcode = 'restrict_violation';
    end if;
  end if;
  return new;
end;
$$;

comment on function public.enforce_ticket_completion_photo() is
  'Database backstop for closure evidence: an "after" attachment record (not a finished upload, so offline completion still works) OR a non-empty note on this transaction''s ticket_status_history row for the move to done (owner decision 2026-09-30).';
