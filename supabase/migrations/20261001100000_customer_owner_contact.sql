-- ARGAMAN - the business owner's name and phone, on the customer (fix run
-- 2026-10-01, finding 1; owner decision: deals are closed with the business
-- owner, so set-up records THEM, and the branch contact is filled in later
-- on the site card, optionally).
--
-- Display-only data: shown wherever a contact person is shown and the site
-- has none of its own, labelled as the business owner - for the technician
-- too, inside the payload of a visit assigned to them. Nothing is computed
-- on these columns and no permission widens: the API serialises them to
-- whoever could already read the record they ride on.

alter table public.customers
  add column owner_contact_name text,
  add column owner_contact_phone text;

alter table public.customers
  add constraint customers_owner_contact_name_not_blank
    check (owner_contact_name is null or length(btrim(owner_contact_name)) > 0),
  add constraint customers_owner_contact_phone_not_blank
    check (owner_contact_phone is null or length(btrim(owner_contact_phone)) > 0);

comment on column public.customers.owner_contact_name is
  'The business owner - the person deals are closed with. Shown where a site has no contact of its own.';
comment on column public.customers.owner_contact_phone is
  'The business owner''s telephone. Display and dialling only; never computed on.';
