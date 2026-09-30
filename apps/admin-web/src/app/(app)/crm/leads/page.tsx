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
  FormCard,
  FormError,
  FormSuccess,
  LinkButton,
  PageHeader,
  PhoneLink,
  RowLink,
  Section,
  SelectField,
  SubmitButton,
  TextAreaField,
  TextField,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { FilterPanel, SearchForm } from '@/components/entity-ui';
import { serverApiClient } from '@/lib/api';
import { FOLLOW_UP_BUCKET_LABELS, followUpTone } from '@/lib/crm';
import { formatInstant } from '@/lib/format';
import { optionalTextField, runAction, textField, withDone, withError } from '@/lib/forms';

export const dynamic = 'force-dynamic';

/**
 * Every lead, in the round-2c list language: one search box with an icon and
 * no heading, one "סינון" panel of closed fields (the stage, the assignee,
 * the urgency), and rows that carry what a phone call needs — who they are
 * and where they stand, how to reach them, whose they are and when they are
 * owed a call.
 *
 * The search box is one field over name, contact, telephone, address and
 * e-mail, because a person searching for a lead knows one of those and rarely
 * knows which.
 *
 * Creating one asks for a business name and nothing else. A lead forwarded
 * from WhatsApp may carry nothing more for a day, and a form that demanded a
 * telephone number would produce either a lost lead or an invented number.
 * It starts from the "ליד חדש" button at the top, which opens the form above
 * the list (`?new=1`) — a lead has no site card to start from, so the list
 * keeps its top action (principle 10's exception).
 */

const PAGE_SIZE = 100;

function isStage(value: string | undefined): value is LeadStage {
  return value !== undefined && (LEAD_STAGES as readonly string[]).includes(value);
}

function isSource(value: string | undefined): value is LeadSource {
  return value !== undefined && (LEAD_SOURCES as readonly string[]).includes(value);
}

/** "דחיפות": the three work queues, one closed choice. */
type UrgencyChoice = 'overdue' | 'today' | 'unassigned';

function isUrgency(value: string | undefined): value is UrgencyChoice {
  return value === 'overdue' || value === 'today' || value === 'unassigned';
}

interface LeadListFilters {
  q?: string | undefined;
  stage?: LeadStage | undefined;
  urgency?: UrgencyChoice | undefined;
  assigned?: string | undefined;
  cursor?: string | undefined;
}

/** A link back to this list with the filters that are actually set. */
function listHref(filters: LeadListFilters): string {
  const query = new URLSearchParams();
  if (filters.q !== undefined && filters.q !== '') query.set('q', filters.q);
  if (filters.stage !== undefined) query.set('stage', filters.stage);
  if (filters.urgency !== undefined) query.set('urgency', filters.urgency);
  if (filters.assigned !== undefined && filters.assigned !== '')
    query.set('assigned', filters.assigned);
  if (filters.cursor !== undefined) query.set('cursor', filters.cursor);
  const text = query.toString();
  return text === '' ? '/crm/leads' : `/crm/leads?${text}`;
}

/** The set filters, as hidden inputs for the search form. */
function hiddenFilters(filters: LeadListFilters): Record<string, string> {
  const hidden: Record<string, string> = {};
  if (filters.stage !== undefined) hidden['stage'] = filters.stage;
  if (filters.urgency !== undefined) hidden['urgency'] = filters.urgency;
  if (filters.assigned !== undefined && filters.assigned !== '')
    hidden['assigned'] = filters.assigned;
  return hidden;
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
    urgency?: string;
    assigned?: string;
    q?: string;
    cursor?: string;
    error?: string;
    done?: string;
    new?: string;
  }>;
}) {
  const params = await searchParams;
  const adding = params.new === '1';
  // The panel's urgency choice, and the older links still honoured: the CRM
  // hub's `?follow_up=…` and `?unassigned=1&open_only=1` read as the choice.
  const urgency: UrgencyChoice | undefined = isUrgency(params.urgency)
    ? params.urgency
    : isUrgency(params.follow_up)
      ? params.follow_up
      : params.unassigned === '1'
        ? 'unassigned'
        : undefined;
  const filters: LeadListFilters = {
    q: params.q === '' ? undefined : params.q,
    stage: isStage(params.stage) ? params.stage : undefined,
    urgency,
    assigned: params.assigned === '' ? undefined : params.assigned,
  };
  // A source filter arrives only by link; the panel keeps to the three the
  // office actually reaches for.
  const source = isSource(params.source) ? params.source : undefined;

  const client = serverApiClient();

  let leads: LeadSummary[];
  let nextCursor: string | null;
  let employees: EmployeeSummary[] = [];

  try {
    const [page, staff] = await Promise.all([
      listLeads(client, {
        stage: filters.stage,
        source,
        follow_up:
          filters.urgency === 'overdue' || filters.urgency === 'today'
            ? filters.urgency
            : undefined,
        // "No owner" always means "no owner and still open" — the same rule
        // as the CRM dashboard's count, so the two reconcile.
        unassigned: filters.urgency === 'unassigned' ? true : undefined,
        open_only: filters.urgency === 'unassigned' || params.open_only === '1' ? true : undefined,
        assigned_employee_id: filters.assigned,
        q: filters.q,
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

  // The row carries what identifies and selects (principle 8): who and where
  // they stand, how to reach them, whose they are and when they are owed.
  const columns: readonly Column<LeadSummary>[] = [
    {
      header: 'העסק',
      cell: (lead) => (
        <>
          <RowLink href={`/crm/leads/${lead.id}`} label={lead.business_name} />
          <span className="block text-xs text-muted">{LEAD_STAGE_LABELS[lead.stage]}</span>
        </>
      ),
    },
    {
      header: 'איש קשר',
      cell: (lead) => (
        <>
          {lead.contact_name ?? '—'}
          {lead.phone === null ? null : (
            <>
              {' · '}
              <PhoneLink phone={lead.phone} />
            </>
          )}
        </>
      ),
    },
    { header: 'אחראי', cell: (lead) => lead.assigned_employee_name ?? 'ללא אחראי' },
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
  ];

  const activeCount =
    (filters.stage !== undefined ? 1 : 0) +
    (filters.urgency !== undefined ? 1 : 0) +
    (filters.assigned !== undefined ? 1 : 0);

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

      <div className="mb-4 space-y-3">
        <SearchForm
          action="/crm/leads"
          defaultValue={filters.q ?? ''}
          placeholder="שם, איש קשר, טלפון או כתובת"
          hidden={hiddenFilters(filters)}
        />

        <FilterPanel
          action="/crm/leads"
          activeCount={activeCount}
          clearHref={listHref({ q: filters.q })}
          {...(filters.q === undefined ? {} : { hidden: { q: filters.q } })}
        >
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <SelectField
              name="stage"
              label="שלב"
              defaultValue={filters.stage ?? ''}
              options={[
                { value: '', label: 'כל השלבים' },
                ...LEAD_STAGES.map((value) => ({ value, label: LEAD_STAGE_LABELS[value] })),
              ]}
            />
            <SelectField
              name="assigned"
              label="אחראי"
              defaultValue={filters.assigned ?? ''}
              options={[
                { value: '', label: 'כל האחראים' },
                ...employees.map((employee) => ({
                  value: employee.id,
                  label: employee.full_name,
                })),
              ]}
            />
            <SelectField
              name="urgency"
              label="דחיפות"
              defaultValue={filters.urgency ?? ''}
              options={[
                { value: '', label: 'הכול' },
                { value: 'overdue', label: 'באיחור' },
                { value: 'today', label: 'להיום' },
                { value: 'unassigned', label: 'ללא אחראי' },
              ]}
            />
          </div>
        </FilterPanel>
      </div>

      <DataTable
        columns={columns}
        rows={leads}
        rowKey={(lead) => lead.id}
        empty="אין לידים שעונים על הסינון הזה."
      />

      {(nextCursor !== null || params.cursor !== undefined) && (
        <p className="mt-4 flex flex-wrap gap-4 text-sm">
          {params.cursor !== undefined && <RowLink href={listHref(filters)} label="חזרה לחדשים" />}
          {nextCursor !== null && (
            <RowLink
              href={listHref({ ...filters, cursor: nextCursor })}
              label="ללידים ישנים יותר"
            />
          )}
        </p>
      )}
    </>
  );
}
