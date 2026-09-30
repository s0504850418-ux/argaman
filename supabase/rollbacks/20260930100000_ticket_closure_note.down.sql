-- rollback-of: 20260930100000_ticket_closure_note.sql
-- policy: reversible
--
-- ARGAMAN - the down script of the photo-OR-note closure evidence rule.
--
-- What it undoes: restores public.enforce_ticket_completion_photo() to its
-- original text from 20260909100400_tickets.sql, under which closing a
-- ticket as done requires an "after" attachment record and a note excuses
-- nothing. The trigger tickets_require_completion_photo was never touched
-- and is not touched here.
--
-- What it loses: no rows and no values. A ticket already closed with a note
-- and no photo stays done (done is terminal); only future closes are judged
-- by the stricter original rule again.
--
-- Applying the migration again re-widens the rule.
--
-- Never under supabase/migrations: the CLI must never apply a down script.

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
    ) then
      raise exception
        'Ticket % cannot be completed without an "after" photo attachment.', new.id
        using errcode = 'restrict_violation';
    end if;
  end if;
  return new;
end;
$$;

comment on function public.enforce_ticket_completion_photo() is
  'Database backstop for the mandatory completion photo. Requires the attachment record, not a finished upload, so offline completion still works.';

do $history$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20260930100000';
  end if;
end
$history$;
