import { getCrmDashboard, listLeads } from '@argaman/api-client';
import type { CrmDashboard, LeadSummary } from '@argaman/api-client';
import { LEAD_PIPELINE_STAGES, LEAD_STAGE_LABELS } from '@argaman/shared-types';

import {
  Badge,
  Card,
  CardGrid,
  DataTable,
  ErrorPanel,
  PageHeader,
  RowLink,
  Section,
  Stat,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { FOLLOW_UP_BUCKET_LABELS, followUpTone, leadsHref } from '@/lib/crm';
import { formatInstant } from '@/lib/format';

export const dynamic = 'force-dynamic';

/**
 * The screen the office opens in the morning.
 *
 * Not a pipeline and not a report: a list of what is owed a person today, in
 * the order somebody would work through it — the ones already late, then the
 * ones due, then the ones nobody has picked up. Every row goes straight to the
 * lead, because the next act is always on that page.
 *
 * The numbers along the top are counts of rows that exist and nothing else.
 * There is no forecast, no score and no projected revenue here: a forecast is
 * a claim about the future dressed as a measurement, and nobody has decided
 * how this business would make one.
 */

function leadColumns(): readonly Column<LeadSummary>[] {
  return [
    {
      header: 'העסק',
      cell: (lead) => <RowLink href={`/crm/leads/${lead.id}`} label={lead.business_name} />,
    },
    { header: 'איש קשר', cell: (lead) => lead.contact_name ?? '—' },
    { header: 'טלפון', cell: (lead) => lead.phone ?? '—' },
    { header: 'שלב', cell: (lead) => LEAD_STAGE_LABELS[lead.stage] },
    {
      header: 'מעקב',
      cell: (lead) => (
        <Badge
          label={
            lead.next_follow_up_at === null
              ? FOLLOW_UP_BUCKET_LABELS['none']!
              : formatInstant(lead.next_follow_up_at)
          }
          tone={followUpTone(lead.follow_up_bucket)}
        />
      ),
    },
    { header: 'אחראי', cell: (lead) => lead.assigned_employee_name ?? 'ללא אחראי' },
  ];
}

export default async function CrmHomePage() {
  const client = serverApiClient();

  let dashboard: CrmDashboard;
  let overdue: LeadSummary[];
  let today: LeadSummary[];
  let unassigned: LeadSummary[];

  try {
    const [summary, overduePage, todayPage, unassignedPage] = await Promise.all([
      getCrmDashboard(client),
      listLeads(client, { follow_up: 'overdue', limit: 50 }),
      listLeads(client, { follow_up: 'today', limit: 50 }),
      listLeads(client, { unassigned: true, open_only: true, limit: 50 }),
    ]);
    dashboard = summary;
    overdue = overduePage.items;
    today = todayPage.items;
    unassigned = unassignedPage.items;
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const columns = leadColumns();

  return (
    <>
      <PageHeader
        title="לידים"
        description="מה שדורש טיפול היום, לפי הסדר שבו כדאי לעבור עליו. כל שורה מובילה ישירות לליד."
        actions={<RowLink href="/crm/leads" label="כל הלידים" />}
      />

      <CardGrid>
        <Stat
          label="באיחור"
          value={String(dashboard.follow_ups_overdue)}
          hint="מעקבים שהמועד שלהם עבר"
          href={leadsHref({ followUp: 'overdue' })}
        />
        <Stat
          label="להיום"
          value={String(dashboard.follow_ups_due_today)}
          hint="מעקבים שנקבעו להיום"
          href={leadsHref({ followUp: 'today' })}
        />
        <Stat
          label="ללא אחראי"
          value={String(dashboard.unassigned)}
          hint="לידים פתוחים שאיש אינו מטפל בהם"
          href={leadsHref({ unassigned: true })}
        />
        <Stat
          label="ללא מעקב"
          value={String(dashboard.open_without_follow_up)}
          hint="לידים פתוחים שלא נקבע להם צעד הבא"
        />
        <Stat
          label="לידים חדשים"
          value={String(dashboard.new_leads_last_30_days)}
          hint="נפתחו בשלושים הימים האחרונים"
        />
        <Stat
          label="נסגרו בהצלחה"
          value={String(dashboard.won)}
          hint={`מתוכם ${String(dashboard.converted)} הומרו ללקוח`}
          href={leadsHref({ stage: 'won' })}
        />
      </CardGrid>

      <Section
        title="הצנרת"
        description="כמה לידים יש בכל שלב. השלבים הריקים מוצגים גם הם, כדי שיהיה ברור היכן נעצרים."
      >
        <Card>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {LEAD_PIPELINE_STAGES.map((stage) => {
              const entry = dashboard.by_stage.find((row) => row.stage === stage);
              return (
                <div key={stage}>
                  <div className="text-xs text-neutral-500 dark:text-neutral-400">
                    {LEAD_STAGE_LABELS[stage]}
                  </div>
                  <div className="mt-0.5 text-xl font-semibold tabular-nums">
                    <RowLink href={leadsHref({ stage })} label={String(entry?.count ?? 0)} />
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      </Section>

      <Section title="באיחור" description="הכי דחוף. מעקב שהמועד שלו כבר עבר.">
        <DataTable
          columns={columns}
          rows={overdue}
          rowKey={(lead) => lead.id}
          empty="אין מעקבים באיחור."
        />
      </Section>

      <Section title="להיום">
        <DataTable
          columns={columns}
          rows={today}
          rowKey={(lead) => lead.id}
          empty="אין מעקבים שנקבעו להיום."
        />
      </Section>

      <Section
        title="ללא אחראי"
        description="לידים פתוחים שאיש עדיין לא לקח על עצמו. שיוך נעשה ידנית — המערכת אינה משייכת לבד."
      >
        <DataTable
          columns={columns}
          rows={unassigned}
          rowKey={(lead) => lead.id}
          empty="לכל הלידים הפתוחים יש אחראי."
        />
      </Section>
    </>
  );
}
