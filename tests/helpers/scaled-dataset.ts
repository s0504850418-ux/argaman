import type { Pool } from 'pg';

/**
 * A business at scale, written by `generate_series` in a handful of statements.
 *
 * Used twice: at a small scale by `tests/integration/pagination-walk.test.ts`,
 * which is part of the normal suite and walks every list page by page; and at
 * the scale `docs/PERFORMANCE.md` section 6 calls the comfortable ceiling by
 * `tests/integration/load-scaled.test.ts`, which is not (it is gated on
 * `ARGAMAN_LOAD_TEST=1`).
 *
 * Two things are deliberate, because they are what a list gets wrong:
 *
 *   * **Ties on the sort key.** Every time-ordered row shares its timestamp
 *     with two others (`g / 3` seconds back from a fixed instant), the way a
 *     bulk insert in one transaction does — an import, a fan-out, a billing
 *     run. The timestamps carry microseconds (.123456), which JavaScript's
 *     Date cannot hold. A page that ends inside a group, or a cursor that
 *     rounds to the millisecond, loses rows.
 *   * **Hebrew names, repeated.** Customer and site names are Hebrew and each
 *     occurs several times, so a name-ordered page often ends on a name that
 *     continues on the next page, and the cursor carries Hebrew text.
 *
 * Nothing here goes through the API: it is the data, not the behaviour, and
 * writing 100,000 visits through handlers would measure the handlers.
 */

export interface DatasetScale {
  customers: number;
  sites: number;
  visits: number;
  tickets: number;
  sos: number;
  /** Charges on the first site, whose charge list is walked. */
  busySiteCharges: number;
  /** Monthly charges on every other site. */
  chargesPerSite: number;
  audit: number;
  /** In-app notifications to the owner, whose inbox is walked. */
  notifications: number;
  expenses: number;
  leads: number;
  quotes: number;
}

export const SMALL_SCALE: DatasetScale = {
  customers: 90,
  sites: 150,
  visits: 400,
  tickets: 120,
  sos: 60,
  busySiteCharges: 60,
  chargesPerSite: 0,
  audit: 120,
  notifications: 90,
  expenses: 90,
  leads: 90,
  quotes: 60,
};

/** PERFORMANCE.md section 6, "comfortable ceiling", and the brief's figures. */
export const LOAD_SCALE: DatasetScale = {
  customers: 2_000,
  sites: 5_000,
  visits: 100_000,
  tickets: 20_000,
  sos: 3_000,
  busySiteCharges: 240,
  chargesPerSite: 4,
  audit: 50_000,
  notifications: 5_000,
  expenses: 10_000,
  leads: 5_000,
  quotes: 3_000,
};

export interface Dataset {
  ownerEmployeeId: string;
  busySiteId: string;
}

/** The instant the time-ordered rows count back from, with microseconds. */
const BASE = `timestamptz '2026-09-01 10:00:00.123456+00'`;
/** Three rows per second: every row shares its timestamp with two others. */
const TIED = (g: string) => `${BASE} - make_interval(secs => (${g}) / 3)`;

const HEBREW_WORDS = `array['אלון','ברוש','גפן','דקל','הדס','ורד','זית','חצב','טל','יסמין','כלנית','לוטם']`;

export async function buildDataset(
  pool: Pool,
  scale: DatasetScale,
  owner: { employeeId: string },
): Promise<Dataset> {
  const run = (sql: string, params: unknown[] = []) => pool.query(sql, params);

  // Names repeat: a third as many distinct names as rows.
  await run(
    `insert into public.customers (name)
     select 'לקוח ' || (${HEBREW_WORDS})[1 + g % 12] || ' ' || lpad((g % greatest($1 / 3, 1))::text, 4, '0')
       from generate_series(0, $1 - 1) g`,
    [scale.customers],
  );

  await run(
    `with c as (select id, row_number() over (order by id) - 1 as n from public.customers)
     insert into public.sites (customer_id, name, address, service_area)
     select c.id,
            'סניף ' || (${HEBREW_WORDS})[1 + g % 12] || ' ' || lpad((g % greatest($1 / 4, 1))::text, 4, '0'),
            'רחוב ' || (${HEBREW_WORDS})[1 + (g / 12) % 12] || ' ' || (g % 200)::text,
            'ירושלים'
       from generate_series(0, $1 - 1) g
       join c on c.n = g % $2`,
    [scale.sites, scale.customers],
  );

  await run(
    `insert into public.site_plans
       (site_id, plan_type, visits_per_month, hours_per_visit, monthly_price, sos_hourly_rate,
        valid_from, created_by)
     select id, 'standard', 4, 3.00, 2400.00, 400.00, '2026-01-01', $1 from public.sites`,
    [owner.employeeId],
  );

  // The site whose charge list is walked: the first by id, deterministic.
  const busy = await pool.query<{ id: string; plan_id: string }>(
    `select s.id, p.id as plan_id from public.sites s
       join public.site_plans p on p.site_id = s.id
      order by s.id limit 1`,
  );
  const busySite = busy.rows[0]!;

  await run(
    `with s as (select s.id, p.id as plan_id, row_number() over (order by s.id) - 1 as n
                  from public.sites s join public.site_plans p on p.site_id = s.id)
     insert into public.visits
       (site_id, site_plan_id, scheduled_date, scheduled_start_time, planned_duration_minutes)
     select s.id, s.plan_id, date '2026-01-01' + (g % 540), time '07:00' + make_interval(hours => g % 10), 120
       from generate_series(0, $1 - 1) g
       join s on s.n = g % $2`,
    [scale.visits, scale.sites],
  );

  await run(
    `with s as (select id, row_number() over (order by id) - 1 as n from public.sites)
     insert into public.tickets
       (site_id, title, status, created_by_type, created_by_employee_id, created_at)
     select s.id, 'נזילה ' || (${HEBREW_WORDS})[1 + g % 12] || ' ' || g::text, 'open', 'employee', $3,
            ${TIED('g')}
       from generate_series(0, $1 - 1) g
       join s on s.n = g % $2`,
    [scale.tickets, scale.sites, owner.employeeId],
  );

  await run(
    `with s as (select id, row_number() over (order by id) - 1 as n from public.sites)
     insert into public.sos_requests
       (site_id, assigned_employee_id, created_by_employee_id, requested_at, arrival_target_at)
     select s.id, $3, $3, ${TIED('g')}, ${TIED('g')} + interval '3 hours'
       from generate_series(0, $1 - 1) g
       join s on s.n = g % $2`,
    [scale.sos, scale.sites, owner.employeeId],
  );

  // The busy site's charges: one month each, created in tied triples.
  await run(
    `insert into public.charges
       (site_id, charge_type, source_id, amount, vat_amount, plan_snapshot,
        billing_period_start, billing_period_end, created_at)
     select $1, 'plan_monthly', $2, 2400.00, 432.00, '{}'::jsonb,
            (date '2026-01-01' + make_interval(months => g))::date,
            (date '2026-01-01' + make_interval(months => g + 1) - interval '1 day')::date,
            ${TIED('g')}
       from generate_series(0, $3 - 1) g`,
    [busySite.id, busySite.plan_id, scale.busySiteCharges],
  );

  if (scale.chargesPerSite > 0) {
    await run(
      `insert into public.charges
         (site_id, charge_type, source_id, amount, vat_amount, plan_snapshot,
          billing_period_start, billing_period_end, status, paid_at, created_at)
       select p.site_id, 'plan_monthly', p.id, 2400.00, 432.00, '{}'::jsonb,
              (date '2026-01-01' + make_interval(months => m))::date,
              (date '2026-01-01' + make_interval(months => m + 1) - interval '1 day')::date,
              case when m % 2 = 0 then 'paid' else 'unpaid' end::public.charge_status,
              case when m % 2 = 0 then ${BASE} end,
              ${BASE} - make_interval(days => 30 * ($2 - m))
         from public.site_plans p
         cross join generate_series(0, $2 - 1) m
        where p.site_id <> $1`,
      [busySite.id, scale.chargesPerSite],
    );
  }

  await run(
    `with s as (select id, row_number() over (order by id) - 1 as n from public.sites)
     insert into public.audit_log (actor_type, actor_employee_id, action, entity_type, entity_id, site_id, occurred_at)
     select 'employee', $3, 'site.updated', 'sites', s.id, s.id, ${TIED('g')}
       from generate_series(0, $1 - 1) g
       join s on s.n = g % $2`,
    [scale.audit, scale.sites, owner.employeeId],
  );

  const event = await pool.query<{ id: string }>(
    `insert into public.business_events (event_type, related_entity_type, related_entity_id, site_id, payload)
     values ('technician_en_route', 'visits', gen_random_uuid(), $1, '{}'::jsonb) returning id`,
    [busySite.id],
  );
  await run(
    `insert into public.notification_deliveries
       (business_event_id, recipient_type, recipient_employee_id, channel, status, title, body,
        sent_at, delivered_at, created_at)
     select $1, 'employee', $2, 'in_app', 'delivered', 'טכנאי בדרך', 'הודעה ' || g::text,
            ${TIED('g')}, ${TIED('g')}, ${TIED('g')}
       from generate_series(0, $3 - 1) g`,
    [event.rows[0]!.id, owner.employeeId, scale.notifications],
  );

  // What the sink recorded instead of sending, one row per delivery above.
  await run(
    `insert into public.notification_sink
       (notification_delivery_id, business_event_id, event_type, related_entity_type,
        related_entity_id, channel, recipient_type, recipient_employee_id, title, body, attempt,
        reason, recorded_at)
     select d.id, d.business_event_id, 'technician_en_route', 'visits', gen_random_uuid(),
            d.channel, d.recipient_type, d.recipient_employee_id, d.title, d.body, 1,
            'environment', d.created_at
       from public.notification_deliveries d where d.business_event_id = $1`,
    [event.rows[0]!.id],
  );

  const category = await pool.query<{ id: string }>(
    `insert into public.expense_categories (name) values ('דלק לבדיקת עומס') returning id`,
  );
  await run(
    `insert into public.expenses
       (category_id, date, amount, description, recorded_by_employee_id, cost_class, fixed_kind, created_at)
     select $1, date '2026-01-01' + (g % 240), 100.00 + g, 'תדלוק ' || g::text, $2, 'fixed', 'overhead',
            ${TIED('g')}
       from generate_series(0, $3 - 1) g`,
    [category.rows[0]!.id, owner.employeeId, scale.expenses],
  );

  await run(
    `insert into public.leads (business_name, contact_name, source, stage, created_by_employee_id, created_at)
     select 'עסק ' || (${HEBREW_WORDS})[1 + g % 12] || ' ' || g::text, 'איש קשר', 'phone', 'new', $1,
            ${TIED('g')}
       from generate_series(0, $2 - 1) g`,
    [owner.employeeId, scale.leads],
  );

  await run(
    `with s as (select id, row_number() over (order by id) - 1 as n from public.sites)
     insert into public.quotes (site_id, source, description, is_standard, created_by_employee_id, created_at)
     select s.id, 'technician_identified', 'החלפת צנרת ' || g::text, true, $3, ${TIED('g')}
       from generate_series(0, $1 - 1) g
       join s on s.n = g % $2`,
    [scale.quotes, scale.sites, owner.employeeId],
  );

  await run('analyze');

  return { ownerEmployeeId: owner.employeeId, busySiteId: busySite.id };
}
