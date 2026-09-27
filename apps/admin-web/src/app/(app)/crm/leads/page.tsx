import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { createLead, listEmployees, listLeads } from '@argaman/api-client';
import type { EmployeeSummary, LeadSummary } from '@argaman/api-client';
import {
  LEAD_SOURCES,
  LEAD_SOURCE_LABELS,
  LEAD_STAGES,
  LEAD_STAGE_LABELS,
} from '@argaman/shared-types';
import type { LeadSource, LeadStage } from '@argaman/shared-types';

import {
  ActionRow,
  Badge,
  CancelLink,
  DataTable,
  ErrorPanel,
  FilterTabs,
  FormCard,
  FormError,
  FormSuccess,
  LinkButton,
  PageHeader,
  RowLink,
  Section,
  SelectField,
  SubmitButton,
  TextAreaField,
  TextField,
} from '@/components/ui';
import type { Column, FilterOption } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { FOLLOW_UP_BUCKET_LABELS, followUpTone, leadsHref } from '@/lib/crm';
import type { LeadFilters } from '@/lib/crm';
import { formatInstant } from '@/lib/format';
import { optionalTextField, runAction, textField, withDone, withError } from '@/lib/forms';

export const dynamic = 'force-dynamic';

/**
 * Every lead, filtered the way somebody actually asks for them.
 *
 * The filters along the top are the questions the office puts to this list —
 * which stage, whose, what needs chasing — and each is one click. The search
 * box is one field over name, contact, telephone, address and e-mail, because
 * a person searching for a lead knows one of those and rarely knows which.
 *
 * Creating one asks for a business name and nothing else. A lead forwarded
 * from WhatsApp may carry nothing more for a day, and a form that demanded a
 * telephone number would produce either a lost lead or an invented number.
 * It starts from the "ליד חדש" button at the top, which opens the form above
 * the list (`?new=1`) rather than at the bottom of it (owner instruction,
 * part F, 2026-09-27).
 */

const PAGE_SIZE = 100;

function isStage(value: string | undefined): value is LeadStage {
  return value !== undefined && (LEAD_STAGES as readonly string[]).includes(value);
}

function isSource(value: string | undefined): value is LeadSource {
  return value !== undefined && (LEAD_SOURCES as readonly string[]).includes(value);
}

function isFollowUp(value: string | undefined): value is 'today' | 'overdue' | 'scheduled' {
  return value === 'today' || value === 'overdue' || value === 'scheduled';
}

async function open(formData: FormData) {
  'use server';

  let created: string | null = null;

  const failure = await runAction(async () => {
    const lead = await createLead(serverApiClient(), {
      business_name: textField(formData, 'business_name'),
      contact_name: optionalTextField(formData, 'contact_name'),
      phone: optionalTextField(formData, 'phone'),
      email: optionalTextField(formData, 'email'),
      address: optionalTextField(formData, 'address'),
      source: isSource(textField(formData, 'source'))
        ? (textField(formData, 'source') as LeadSource)
        : 'other',
      notes: optionalTextField(formData, 'notes'),
      assigned_employee_id: optionalTextField(formData, 'assigned_employee_id'),
    });
    created = lead.id;
  });

  revalidatePath('/crm/leads');

  if (failure !== null) redirect(withError('/crm/leads?new=1', failure));
  // Straight to the lead that was just opened, because the next act — a call,
  // a note, a follow-up — is always on that page.
  redirect(created === null ? withDone('/crm/leads') : `/crm/leads/${String(created)}`);
}

export default async function LeadsPage({
  searchParams,
}: {
  searchParams: Promise<{
    stage?: string;
    source?: string;
    follow_up?: string;
    unassigned?: string;
    open_only?: string;
    q?: string;
    cursor?: string;
    error?: string;
    done?: string;
    new?: string;
  }>;
}) {
  const params = await searchParams;
  const adding = params.new === '1';
  const stage = isStage(params.stage) ? params.stage : undefined;
  const source = isSource(params.source) ? params.source : undefined;
  const followUp = isFollowUp(params.follow_up) ? params.follow_up : undefined;
  const unassigned = params.unassigned === '1';
  // The list follows the link rather than assuming: 'no owner' always arrives
  // with open_only, and the tab for it is built by the same helper.
  const openOnly = params.open_only === '1';
  const q = params.q ?? '';

  const client = serverApiClient();

  let leads: LeadSummary[];
  let nextCursor: string | null;
  let employees: EmployeeSummary[] = [];

  try {
    const [page, staff] = await Promise.all([
      listLeads(client, {
        stage,
        source,
        follow_up: followUp,
        unassigned: unassigned ? true : undefined,
        open_only: openOnly ? true : undefined,
        q: q === '' ? undefined : q,
        cursor: params.cursor ?? null,
        limit: PAGE_SIZE,
      }),
      listEmployees(client).catch(() => null),
    ]);
    leads = page.items;
    nextCursor = page.meta.next_cursor ?? null;
    employees = staff ?? [];
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const columns: readonly Column<LeadSummary>[] = [
    {
      header: 'העסק',
      cell: (lead) => <RowLink href={`/crm/leads/${lead.id}`} label={lead.business_name} />,
    },
    { header: 'איש קשר', cell: (lead) => lead.contact_name ?? '—' },
    { header: 'טלפון', cell: (lead) => lead.phone ?? '—' },
    { header: 'מקור', cell: (lead) => LEAD_SOURCE_LABELS[lead.source] },
    { header: 'שלב', cell: (lead) => LEAD_STAGE_LABELS[lead.stage] },
    {
      header: 'מעקב',
      cell: (lead) => (
        <Badge
          label={
            lead.next_follow_up_at === null
              ? FOLLOW_UP_BUCKET_LABELS['none']!
              : `${FOLLOW_UP_BUCKET_LABELS[lead.follow_up_bucket] ?? ''} · ${formatInstant(lead.next_follow_up_at)}`
          }
          tone={followUpTone(lead.follow_up_bucket)}
        />
      ),
    },
    { header: 'אחראי', cell: (lead) => lead.assigned_employee_name ?? 'ללא אחראי' },
  ];

  const base: LeadFilters = { q: q === '' ? undefined : q };

  const attentionTabs: FilterOption[] = [
    {
      href: leadsHref(base),
      label: 'הכול',
      active: stage === undefined && followUp === undefined && !unassigned && !openOnly,
    },
    {
      href: leadsHref({ ...base, followUp: 'overdue' }),
      label: 'באיחור',
      active: followUp === 'overdue',
    },
    {
      href: leadsHref({ ...base, followUp: 'today' }),
      label: 'להיום',
      active: followUp === 'today',
    },
    { href: leadsHref({ ...base, unassigned: true }), label: 'ללא אחראי', active: unassigned },
  ];

  const stageTabs: FilterOption[] = LEAD_STAGES.map((value) => ({
    href: leadsHref({ ...base, stage: value }),
    label: LEAD_STAGE_LABELS[value],
    active: stage === value,
  }));

  return (
    <>
      <PageHeader
        title="לידים"
        description="חיפוש אחד על שם העסק, איש הקשר, הטלפון, הכתובת והדוא״ל — כי מי שמחפש ליד יודע אחד מהם ולא תמיד יודע איזה."
        actions={
          <ActionRow>
            {!adding && <LinkButton href="/crm/leads?new=1" label="ליד חדש" />}
            <RowLink href="/crm" label="מה דורש טיפול היום" />
          </ActionRow>
        }
      />

      <FormError code={params.error} />
      <FormSuccess message={params.done === '1' ? 'הליד נשמר.' : undefined} />

      {adding && (
        <Section title="ליד חדש">
          <FormCard
            title="פתיחת ליד"
            description="שם העסק הוא השדה היחיד שחובה למלא. אפשר להשלים את השאר אחרי השיחה הראשונה."
            action={open}
          >
            <TextField name="business_name" label="שם העסק" required />
            <TextField name="contact_name" label="איש קשר" />
            <TextField name="phone" label="טלפון" hint="נשמר כפי שהוקלד. אין צורך לנרמל." />
            <TextField name="email" label="דוא״ל" />
            <TextField name="address" label="כתובת או אזור" />
            <SelectField
              name="source"
              label="מקור"
              options={LEAD_SOURCES.map((value) => ({
                value,
                label: LEAD_SOURCE_LABELS[value],
              }))}
            />
            <SelectField
              name="assigned_employee_id"
              label="אחראי"
              options={[
                { value: '', label: 'ללא אחראי — אפשר לשייך אחר כך' },
                ...employees.map((employee) => ({
                  value: employee.id,
                  label: employee.full_name,
                })),
              ]}
            />
            <TextAreaField name="notes" label="הערות" rows={2} />
            <SubmitButton label="פתיחת ליד" />
          </FormCard>
          <CancelLink href="/crm/leads" />
        </Section>
      )}

      <form action="/crm/leads" className="mb-4 flex flex-wrap items-end gap-2">
        <label className="block text-sm">
          <span className="mb-1 block font-medium">חיפוש</span>
          <input
            name="q"
            type="search"
            defaultValue={q}
            placeholder="שם, איש קשר, טלפון או כתובת"
            className="w-72 max-w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-800"
          />
        </label>
        <button
          type="submit"
          className="rounded-md border border-neutral-300 px-3 py-2 text-sm hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
        >
          חיפוש
        </button>
      </form>

      <FilterTabs options={attentionTabs} />
      <FilterTabs options={stageTabs} />

      <DataTable
        columns={columns}
        rows={leads}
        rowKey={(lead) => lead.id}
        empty="אין לידים שעונים על הסינון הזה."
      />

      {(nextCursor !== null || params.cursor !== undefined) && (
        <FilterTabs
          options={[
            ...(params.cursor !== undefined
              ? [
                  {
                    href: leadsHref({ ...base, stage, source, followUp, unassigned }),
                    label: 'חזרה לחדשים',
                    active: false,
                  },
                ]
              : []),
            ...(nextCursor !== null
              ? [
                  {
                    href: leadsHref({
                      ...base,
                      stage,
                      source,
                      followUp,
                      unassigned,
                      cursor: nextCursor,
                    }),
                    label: 'ללידים ישנים יותר',
                    active: false,
                  },
                ]
              : []),
          ]}
        />
      )}
    </>
  );
}
