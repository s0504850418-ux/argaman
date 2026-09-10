-- ARGAMAN — the SOS hourly rate belongs to the package.
--
-- Confirmed business rule: an emergency call-out is billed per hour at a rate
-- that depends on the customer's package. Three rates are in use — 400, 300
-- and 200 ILS per hour — and billing is proportional to the actual duration:
-- 200 for ninety minutes is 300, not 400 and not a rounded-up hour.
--
-- Why it lives here rather than in a table of its own. `site_plans` already IS
-- the customer's package, already snapshots every term that decides a price
-- (visits, hours, monthly price), and is already versioned by valid_from /
-- valid_to with an exclusion constraint forbidding overlap. Putting the rate
-- anywhere else would create a second pricing source that could disagree with
-- the plan, and would need its own history mechanism to answer the question
-- this one answers for free: what did this customer's package charge on the
-- day that call-out happened?
--
-- Nullable, deliberately. There is no default rate: the three are package
-- terms, not a system parameter, and stamping one onto every existing plan
-- would put a figure nobody chose in front of a customer. A plan with no rate
-- cannot have an SOS billed, and the billing run reports that call-out with
-- its reason rather than guessing — the same way it reports one with no
-- recorded arrival.

alter table public.plan_templates
  add column sos_hourly_rate numeric(12, 2);

alter table public.plan_templates
  add constraint plan_templates_sos_rate_non_negative
  check (sos_hourly_rate is null or sos_hourly_rate >= 0);

comment on column public.plan_templates.sos_hourly_rate is
  'What an emergency call-out costs per hour on this package. Copied into a site plan as a snapshot, like every other term; the template may change later without rewriting what a site agreed to.';

alter table public.site_plans
  add column sos_hourly_rate numeric(12, 2);

alter table public.site_plans
  add constraint site_plans_sos_rate_non_negative
  check (sos_hourly_rate is null or sos_hourly_rate >= 0);

comment on column public.site_plans.sos_hourly_rate is
  'The SOS hourly rate in force for this site while this plan version was valid. Snapshot, never re-derived: an old call-out is billed at the rate its package carried on the day, not at today''s.';
