-- rollback-of: 20261001100000_customer_owner_contact.sql
-- policy: reversible
-- loses-column: public.customers.owner_contact_name
-- loses-column: public.customers.owner_contact_phone
-- (the loss: every owner name and phone typed)
--
-- ARGAMAN - drops the business-owner contact columns whole. Nothing else
-- references them; sites and their own contact columns stand untouched.
--
-- Never under supabase/migrations: the CLI must never apply a down script.

alter table public.customers
  drop constraint if exists customers_owner_contact_name_not_blank,
  drop constraint if exists customers_owner_contact_phone_not_blank;

alter table public.customers
  drop column if exists owner_contact_name,
  drop column if exists owner_contact_phone;

do $history$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20261001100000';
  end if;
end
$history$;
