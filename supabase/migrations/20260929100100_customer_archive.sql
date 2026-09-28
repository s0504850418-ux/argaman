-- ARGAMAN - archiving a customer (owner instruction, round 2a, 2026-09-29,
-- item 4: "ארכוב לקוח").
--
-- An archive is a status, never a delete. The customer and every one of its
-- sites move to the existing `cancelled` status (ERD.md section 1 already
-- carries it; no route set it until now), their future scheduled visits are
-- cancelled with the reason, and nothing else changes: charges, payments,
-- credits, tickets and history stay exactly as they are. A cancelled site is
-- neither rolled forward (scheduling-service.ts reads active sites only) nor
-- billed for a new month (billing-service.ts bills active sites only).
--
-- The three columns record who archived it, when and why, so the "בארכיון"
-- list can say so without reading the audit log (which only the owner may
-- read). Restoring clears them; the audit log keeps both acts.

alter table public.customers
  add column archived_at timestamptz,
  add column archived_reason text,
  add column archived_by_employee_id uuid references public.employees (id) on delete restrict;

alter table public.customers
  add constraint customers_archive_recorded_whole check (
    (archived_at is null and archived_reason is null and archived_by_employee_id is null)
    or (
      archived_at is not null
      and archived_reason is not null
      and length(btrim(archived_reason)) > 0
      and archived_by_employee_id is not null
      and status = 'cancelled'
    )
  );

comment on column public.customers.archived_at is
  'When the customer was archived (round 2a item 4); null when not archived.';
comment on column public.customers.archived_reason is
  'Why the customer was archived; required with archived_at.';
comment on column public.customers.archived_by_employee_id is
  'Who archived the customer; required with archived_at.';
