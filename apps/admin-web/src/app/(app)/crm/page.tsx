import { getCrmDashboard, listLeads } from '@argaman/api-client';
import type { CrmDashboard, LeadSummary, ListResult } from '@argaman/api-client';
import { LEAD_PIPELINE_STAGES, LEAD_STAGE_LABELS } from '@argaman/shared-types';

import {
  ActionRow,
  Badge,
  Card,
  CardGrid,
  DataTable,
  ErrorPanel,
  LinkButton,
  PageHeader,
  RowLink,
  Section,
  Stat,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { FOLLOW_UP_BUCKET_LABELS, followUpTone, leadsHref } from '@/lib/crm';
import { formatInstant } from '@/lib/format';
import { softRead } from '@/lib/soft-read';
import type { SoftRead } from '@/lib/soft-read';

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

  // Four reads in one round trip, each allowed to fail on its own: a refusal
  // or a fault in one of them costs that section, and the other three stand.
  const [summaryRead, overdueRead, todayRead, unassignedRead] = await Promise.all([
    softRead(() => getCrmDashboard(client)),
    softRead(() => listLeads(client, { follow_up: 'overdue', limit: 50 })),
    softRead(() => listLeads(client, { follow_up: 'today', limit: 50 })),
    softRead(() => listLeads(client, { unassigned: true, open_only: true, limit: 50 })),
  ]);

  // All four gone is the API being unreachable, and that deserves the reason
  // rather than four copies of it.
  if ([summaryRead, overdueRead, todayRead, unassignedRead].every((read) => read.value === null)) {
    return <ErrorPanel error={summaryRead.error} />;
  }

  const columns = leadColumns();

  return (
    <>
      <PageHeader
        title="לידים"
        description="מה שדורש טיפול היום, לפי הסדר שבו כדאי לעבור עליו. כל שורה מובילה ישירות לליד."
        actions={
          <ActionRow>
            {/* The lead form opens above the full list (owner instruction, part F). */}
            <LinkButton href="/crm/leads?new=1" label="ליד חדש" />
            <RowLink href="/crm/leads" label="כל הלידים" />
          </ActionRow>
        }
      />

      {summaryRead.value === null ? (
        <ErrorPanel error={summaryRead.error} />
      ) : (
        <Summary dashboard={summaryRead.value} />
      )}

      <Section title="באיחור" description="הכי דחוף. מעקב שהמועד שלו כבר עבר.">
        <LeadList read={overdueRead} columns={columns} empty="אין מעקבים באיחור." />
      </Section>

      <Section title="להיום">
        <LeadList read={todayRead} columns={columns} empty="אין מעקבים שנקבעו להיום." />
      </Section>

      <Section
        title="ללא אחראי"
        description="לידים פתוחים שאיש עדיין לא לקח על עצמו. שיוך נעשה ידנית — המערכת אינה משייכת לבד."
      >
        <LeadList read={unassignedRead} columns={columns} empty="לכל הלידים הפתוחים יש אחראי." />
      </Section>
    </>
  );
}

/** The counts along the top and the pipeline under them: one read, one section. */
function Summary({ dashboard }: { dashboard: CrmDashboard }) {
  return (
    <>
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
    </>
  );
}

/** One list of leads, or the reason it did not come. */
function LeadList({
  read,
  columns,
  empty,
}: {
  read: SoftRead<ListResult<LeadSummary>>;
  columns: readonly Column<LeadSummary>[];
  empty: string;
}) {
  if (read.value === null) return <ErrorPanel error={read.error} />;

  return (
    <DataTable columns={columns} rows={read.value.items} rowKey={(lead) => lead.id} empty={empty} />
  );
}
