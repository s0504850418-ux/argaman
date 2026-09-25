-- ARGAMAN - a visit's checklist keeps the items it was opened with.
--
-- Found on the simulated work day (2026-09-24): a visit's checklist stored its
-- answers and a pointer to the template, and every screen drew the items from
-- the template as it is now. The office added an item while a visit was open,
-- and the finished visit then showed that item too, unanswered - an old visit
-- changed by a later edit. Removing an item did the opposite: its answer
-- vanished from the screen and a queued offline write for it was refused.
--
-- From now on the first write of a visit's checklist copies the template's
-- items into template_items, and the visit is drawn and validated from that
-- copy. Editing the template changes the next visit only.
--
-- Existing rows, best available: a completed checklist gets exactly the items
-- that were answered, in the template's order (what was checked, and nothing
-- added since); one still open gets the template as it is now, which is what
-- its technician would have seen on the next refresh anyway. Answers are not
-- touched.

alter table public.visit_checklist_instances
  add column template_items jsonb;

comment on column public.visit_checklist_instances.template_items is
  'The template items ([{key,label}]) as they were when this visit''s checklist was opened. Set on the first write; a later template edit never changes it.';

update public.visit_checklist_instances i
   set template_items = coalesce(
         (select jsonb_agg(item order by ordinality)
            from jsonb_array_elements(t.items) with ordinality as e(item, ordinality)
           where i.results ? (item ->> 'key')),
         '[]'::jsonb)
  from public.maintenance_checklist_templates t
 where t.id = i.template_id
   and i.template_items is null
   and i.completed_at is not null;

update public.visit_checklist_instances i
   set template_items = t.items
  from public.maintenance_checklist_templates t
 where t.id = i.template_id
   and i.template_items is null;

alter table public.visit_checklist_instances
  add constraint visit_checklist_instances_template_items_is_array
  check (template_items is null or jsonb_typeof(template_items) = 'array');
