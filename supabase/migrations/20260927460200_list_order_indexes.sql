-- ARGAMAN — the indexes the hot lists were missing at scale.
--
-- Measured by tests/integration/load-scaled.test.ts against the volumes of
-- docs/PERFORMANCE.md section 6 (5,000 sites, 20,000 tickets, 50,000 audit
-- rows, 100,000 visits); the plans and the before/after numbers are in
-- PERFORMANCE.md section 9. Each index names the query that needs it.
--
-- 1. The newest-first lists with no filter read their whole table and sorted
--    it for every page: tickets (p50 372 ms, and a hash of all 100,000 visits
--    for the left join, because the join ran before the limit), the audit
--    trail and expenses. An index in the list's own order lets a page read
--    the rows it returns and stop; the (instant, id) keyset cursor of
--    20260927 continues from it.
create index if not exists tickets_created_order_idx
  on public.tickets (created_at, id) where deleted_at is null;

create index if not exists audit_log_occurred_order_idx
  on public.audit_log (occurred_at, id);

create index if not exists expenses_created_order_idx
  on public.expenses (created_at, id) where deleted_at is null;

-- 2. A person's inbox, read or not. The unread indexes of 20260909100900
--    serve the badge; the list itself scanned every delivery, the fastest
--    growing table in the schema.
create index if not exists notification_deliveries_employee_inbox_idx
  on public.notification_deliveries (recipient_employee_id, created_at, id)
  where channel = 'in_app';

create index if not exists notification_deliveries_customer_inbox_idx
  on public.notification_deliveries (recipient_customer_user_id, created_at, id)
  where channel = 'in_app';

-- 3. A customer's sites, whether or not a site was since deleted. The owner's
--    home (business-summary, owner-attention.ts) sums a customer's unpaid
--    charges over all their sites — a deleted site's charges are still owed —
--    and the only index on sites.customer_id is partial on `deleted_at is
--    null`, so each customer read every site: 2,000 customers x 5,000 sites,
--    1.35 s at p50.
create index if not exists sites_customer_all_idx on public.sites (customer_id);
