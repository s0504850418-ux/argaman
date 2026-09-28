import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { createQuote, listQuotes, listSites } from '@argaman/api-client';
import type { QuoteSummary, SiteSummary } from '@argaman/api-client';
import { QUOTE_OUTCOMES, QUOTE_SOURCES } from '@argaman/shared-types';
import type { QuoteOutcome } from '@argaman/shared-types';

import {
  Badge,
  CancelLink,
  CheckboxField,
  DataTable,
  ErrorPanel,
  FilterTabs,
  FormCard,
  FormError,
  FormSuccess,
  LinkButton,
  NumberField,
  PageHeader,
  RowLink,
  Section,
  SelectField,
  StatusBadge,
  SubmitButton,
  TextAreaField,
} from '@/components/ui';
import type { Column, FilterOption } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatInstant, formatMoney } from '@/lib/format';
import {
  booleanField,
  optionalMoneyField,
  runAction,
  textField,
  withDone,
  withError,
} from '@/lib/forms';
import { QUOTE_OUTCOME_LABELS, QUOTE_SOURCE_LABELS } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * Quotes for work outside the plan.
 *
 * Nothing is sent from here and nothing is accepted here. The deal is closed
 * by telephone or WhatsApp and written down afterwards, so a quote is a record
 * of what somebody agreed rather than an offer waiting for a click.
 */

const PAGE_SIZE = 100;

function isQuoteOutcome(value: string | undefined): value is QuoteOutcome {
  return value !== undefined && (QUOTE_OUTCOMES as readonly string[]).includes(value);
}

function quotesHref(params: {
  outcome?: QuoteOutcome | undefined;
  pendingOnly?: boolean;
  cursor?: string | undefined;
}): string {
  const query = new URLSearchParams();
  if (params.outcome !== undefined) query.set('outcome', params.outcome);
  if (params.pendingOnly === true) query.set('waiting', '1');
  if (params.cursor !== undefined) query.set('cursor', params.cursor);
  const text = query.toString();
  return text === '' ? '/quotes' : `/quotes?${text}`;
}

async function open(formData: FormData) {
  'use server';

  const failure = await runAction(async () => {
    await createQuote(serverApiClient(), {
      site_id: textField(formData, 'site_id'),
      source:
        textField(formData, 'source') === 'customer_requested'
          ? 'customer_requested'
          : 'technician_identified',
      description: textField(formData, 'description'),
      // Unchecked means a price that is not on the price list, which is what
      // makes management approval a precondition for closing it.
      is_standard: booleanField(formData, 'is_standard'),
      // A decimal string, submitted exactly as typed. Nothing here parses it.
      agreed_price: optionalMoneyField(formData, 'agreed_price'),
    });
  });

  revalidatePath('/quotes');

  // A refusal reopens the form, so the reason is read beside it.
  if (failure !== null) redirect(withError('/quotes?new=1', failure));
  redirect(withDone('/quotes'));
}

export default async function QuotesPage({
  searchParams,
}: {
  searchParams: Promise<{
    outcome?: string;
    waiting?: string;
    cursor?: string;
    error?: string;
    done?: string;
    new?: string;
  }>;
}) {
  const params = await searchParams;
  const adding = params.new === '1';
  const outcome = isQuoteOutcome(params.outcome) ? params.outcome : undefined;
  const pendingOnly = params.waiting === '1';
  const client = serverApiClient();
  const actor = await currentActor();
  const mayCreate = hasRole(actor, ['owner_admin', 'office_staff']);

  let quotes: QuoteSummary[];
  let nextCursor: string | null;
  let sites: SiteSummary[] = [];

  try {
    const [page, sitePage] = await Promise.all([
      listQuotes(client, {
        outcome,
        pending_only: pendingOnly ? true : undefined,
        cursor: params.cursor ?? null,
        limit: PAGE_SIZE,
      }),
      mayCreate ? listSites(client, { limit: 200 }).catch(() => null) : Promise.resolve(null),
    ]);
    quotes = page.items;
    nextCursor = page.meta.next_cursor ?? null;
    sites = sitePage?.items ?? [];
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const columns: readonly Column<QuoteSummary>[] = [
    {
      // A quote belongs to a site or to a lead that is not a customer yet, so
      // the column names whichever it has rather than assuming a site.
      header: 'סניף או ליד',
      cell: (quote) => (
        <RowLink
          href={`/quotes/${quote.id}`}
          label={quote.site_name ?? quote.lead_business_name ?? 'ללא שיוך'}
        />
      ),
    },
    { header: 'העבודה', cell: (quote) => quote.description },
    { header: 'מקור', cell: (quote) => QUOTE_SOURCE_LABELS[quote.source] },
    {
      header: 'תמחור',
      cell: (quote) =>
        quote.is_standard ? (
          <Badge label="לפי מחירון" tone="neutral" />
        ) : quote.management_approved_at === null ? (
          <Badge label="מחיר מיוחד · טרם אושר" tone="warning" />
        ) : (
          <Badge label="מחיר מיוחד · אושר" tone="positive" />
        ),
    },
    { header: 'סכום', cell: (quote) => formatMoney(quote.agreed_price), numeric: true },
    {
      header: 'תוצאה',
      cell: (quote) => (
        <StatusBadge status={quote.outcome} label={QUOTE_OUTCOME_LABELS[quote.outcome]} />
      ),
    },
    { header: 'נפתחה', cell: (quote) => formatInstant(quote.created_at) },
  ];

  const tabs: FilterOption[] = [
    { href: quotesHref({}), label: 'הכול', active: outcome === undefined && !pendingOnly },
    { href: quotesHref({ pendingOnly: true }), label: 'ממתינות', active: pendingOnly },
    ...QUOTE_OUTCOMES.map((value) => ({
      href: quotesHref({ outcome: value }),
      label: QUOTE_OUTCOME_LABELS[value],
      active: outcome === value,
    })),
  ];

  return (
    <>
      <PageHeader
        title="הצעות מחיר"
        description="העסקה נסגרת בטלפון או בוואטסאפ ונרשמת כאן. המערכת אינה שולחת הצעות ואינה מקבלת אישור דיגיטלי עליהן."
        {...(mayCreate && !adding
          ? { actions: <LinkButton href="/quotes?new=1" label="הצעת מחיר חדשה" /> }
          : {})}
      />

      <FormError code={params.error} />
      <FormSuccess message={params.done === '1' ? 'הצעת המחיר נרשמה.' : undefined} />

      {/* Opened from the button at the top (owner instruction, part F). */}
      {mayCreate && adding && (
        <Section title="פתיחת הצעת מחיר">
          <FormCard
            title="הצעה חדשה"
            description="מחיר מיוחד — כלומר שאינו לפי המחירון — יידרש לאישור הנהלה לפני שאפשר יהיה לרשום את תוצאתו."
            action={open}
          >
            <SelectField
              name="site_id"
              label="סניף"
              required
              options={[
                { value: '', label: 'בחרו סניף' },
                ...sites.map((site) => ({
                  value: site.id,
                  label: `${site.customer_name} · ${site.name}`,
                })),
              ]}
            />
            <SelectField
              name="source"
              label="מקור ההצעה"
              required
              options={QUOTE_SOURCES.map((value) => ({
                value,
                label: QUOTE_SOURCE_LABELS[value],
              }))}
            />
            <TextAreaField name="description" label="תיאור העבודה" required rows={3} />
            <CheckboxField name="is_standard" value="1" label="מחיר לפי מחירון" defaultChecked />
            <NumberField
              name="agreed_price"
              label="הסכום שסוכם"
              kind="decimal"
              hint="מספר עשרוני בשקלים, למשל 1450.00. אפשר להשאיר ריק ולרשום את הסכום בעת סגירת ההצעה."
            />
            <SubmitButton label="פתיחת הצעה" />
          </FormCard>
          <CancelLink href="/quotes" />
        </Section>
      )}

      <FilterTabs options={tabs} />

      <DataTable
        columns={columns}
        rows={quotes}
        rowKey={(quote) => quote.id}
        empty="אין הצעות מחיר שעונות על הסינון הזה."
      />

      {(nextCursor !== null || params.cursor !== undefined) && (
        <FilterTabs
          options={[
            ...(params.cursor !== undefined
              ? [
                  {
                    href: quotesHref({ outcome, pendingOnly }),
                    label: 'חזרה לחדשות',
                    active: false,
                  },
                ]
              : []),
            ...(nextCursor !== null
              ? [
                  {
                    href: quotesHref({ outcome, pendingOnly, cursor: nextCursor }),
                    label: 'להצעות ישנות יותר',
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
