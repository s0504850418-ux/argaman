import { useCallback, useMemo, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import {
  getBusinessSummary,
  getFinancialDashboard,
  previewBilling,
  runBilling,
} from '@argaman/api-client';
import type { BillingPreviewResult, FinancialDashboard, SiteSummary } from '@argaman/api-client';
import { compare, isValidIsoDate, isZero, sum, toMoneyString } from '@argaman/business-rules';
import { balanceDisplay } from '@argaman/client-core';
import {
  ActionRow,
  BottomSheet,
  Button,
  CollapsedRow,
  ConfirmDialog,
  DateField,
  ErrorPanel,
  FilterButton,
  FilterSheet,
  ListRow,
  Note,
  SectionTitle,
  displayMessage,
  errorReference,
  formatIsoDate,
  formatMoney,
  formatMonth,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import {
  CHARGE_STATUS_LABELS,
  CHARGE_TYPE_LABELS,
  hebrewCount,
  labelFor,
} from '@argaman/shared-types';

import { CustomerSitePicker } from '@/components/customer-site-picker';
import { Loaded, OwnerOnly } from '@/components/staff-ui';
import { optional, useAction, useSites } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * The money screen, in the round-2c language: the counters on top, each
 * opening the list that composes it; then the balances by customer; then the
 * ways deeper in as rows. Every figure is one the documents define, and there
 * are no others. Management only, at the API and in the database.
 *
 * No figure is computed here except one: a customer's balance is the exact
 * sum of the complete per-site balances the dashboard answers (never a page),
 * added with the shared decimal money module — display only, no float, no
 * new endpoint.
 */
export default function StaffFinanceScreen() {
  return (
    <OwnerOnly>
      <FinanceDashboard />
    </OwnerOnly>
  );
}

/** One customer's line in "לפי לקוח": who, what they hold, where it opens. */
interface CustomerMoneyRow {
  key: string;
  name: string;
  /** Signed decimal string: below zero is a credit. */
  balance: string;
  /** The sites composing the balance. */
  openSiteCount: number;
  /** A single-site customer opens the site's money straight away. */
  routeSiteId: string | null;
  customerId: string | null;
  overdue: boolean;
}

function customerRows(
  bySite: FinancialDashboard['receivables']['by_site'],
  sites: readonly SiteSummary[] | null,
  lateCustomerIds: ReadonlySet<string>,
): CustomerMoneyRow[] {
  const siteInfo = new Map((sites ?? []).map((site) => [site.id, site]));
  const sitesPerCustomer = new Map<string, string[]>();
  for (const site of sites ?? []) {
    const list = sitesPerCustomer.get(site.customer_id) ?? [];
    list.push(site.id);
    sitesPerCustomer.set(site.customer_id, list);
  }

  interface Bucket {
    name: string;
    customerId: string | null;
    balances: string[];
    siteIds: string[];
  }
  const order: string[] = [];
  const buckets = new Map<string, Bucket>();
  for (const row of bySite) {
    const info = siteInfo.get(row.site_id);
    // A site beyond the first page of the site list keeps its own row rather
    // than being grouped wrongly; its press opens the site's money.
    const key = info === undefined ? `site-${row.site_id}` : info.customer_id;
    let bucket = buckets.get(key);
    if (bucket === undefined) {
      bucket = {
        name: info === undefined ? row.site_name : info.customer_name,
        customerId: info === undefined ? null : info.customer_id,
        balances: [],
        siteIds: [],
      };
      buckets.set(key, bucket);
      order.push(key);
    }
    bucket.balances.push(row.outstanding_balance);
    bucket.siteIds.push(row.site_id);
  }

  const rows = order.map((key) => {
    const bucket = buckets.get(key)!;
    const allSites =
      bucket.customerId === null ? bucket.siteIds : (sitesPerCustomer.get(bucket.customerId) ?? []);
    return {
      key,
      name: bucket.name,
      balance: toMoneyString(sum(bucket.balances)),
      openSiteCount: bucket.siteIds.length,
      routeSiteId: allSites.length === 1 ? (allSites[0] ?? null) : null,
      customerId: bucket.customerId,
      overdue: bucket.customerId !== null && lateCustomerIds.has(bucket.customerId),
    };
  });
  // The largest debt first; credits last.
  rows.sort((left, right) => compare(right.balance, left.balance));
  return rows;
}

/** "חוב ‎₪X", "יתרת זכות ‎₪X" or "אין יתרה", through the shared helper. */
function customerBalanceLine(balance: string): string {
  if (isZero(balance)) return 'אין יתרה';
  const shown = balanceDisplay(balance, { owed: 'חוב' });
  return `${shown.label} ${formatMoney(shown.amount)}`;
}

function FinanceDashboard() {
  const { api } = useSession();
  const router = useRouter();
  const params = useLocalSearchParams<{
    from?: string;
    to?: string;
    run?: string;
    site_id?: string;
  }>();
  const initialFrom = isValidIsoDate(params.from ?? '') ? (params.from ?? '') : '';
  const initialTo = isValidIsoDate(params.to ?? '') ? (params.to ?? '') : '';

  // The period, behind the one filter button: the sheet edits a draft and
  // "הצגת התוצאות" commits it.
  const [applied, setApplied] = useState<{ from?: string | undefined; to?: string | undefined }>({
    from: initialFrom === '' ? undefined : initialFrom,
    to: initialTo === '' ? undefined : initialTo,
  });
  const [filterOpen, setFilterOpen] = useState(false);
  const [draftFrom, setDraftFrom] = useState(initialFrom);
  const [draftTo, setDraftTo] = useState(initialTo);
  const activeFilters = (applied.from === undefined ? 0 : 1) + (applied.to === undefined ? 0 : 1);

  const load = useCallback(() => getFinancialDashboard(api, applied), [api, applied]);
  const state = useAsync(load, [api, applied]);
  const sites = useSites(api);
  // Only for the overdue tag on a customer's row; a refusal costs the tag.
  const loadSummary = useCallback(() => getBusinessSummary(api).catch(() => null), [api]);
  const summary = useAsync(loadSummary, [api]);
  const lateCustomerIds = useMemo(
    () =>
      new Set((summary.data?.attention?.late_customers.items ?? []).map((row) => row.customer_id)),
    [summary.data],
  );

  // A row of the owner's "not billed" list opens the run with its site chosen
  // (owner instruction, 2026-09-27, evening); nothing is issued until sent.
  const [runOpen, setRunOpen] = useState(params.run === '1');
  const runAction = useAction();

  const applyPeriod = () => {
    setApplied({
      from: isValidIsoDate(draftFrom) ? draftFrom : undefined,
      to: isValidIsoDate(draftTo) ? draftTo : undefined,
    });
    setFilterOpen(false);
  };
  const clearPeriod = () => {
    setDraftFrom('');
    setDraftTo('');
    setApplied({});
    setFilterOpen(false);
  };

  /** The period, carried to a counter's list so it shows the same window. */
  const periodQuery = () => {
    const parts = [
      applied.from === undefined ? null : `from=${applied.from}`,
      applied.to === undefined ? null : `to=${applied.to}`,
    ].filter((part): part is string => part !== null);
    return parts.length === 0 ? '' : `?${parts.join('&')}`;
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      {/* The run stays a top action (owner instruction, part F); its result stays on the screen. */}
      <Button label="הרצת חיובים" onPress={() => setRunOpen(true)} />
      {runAction.done === null ? null : <Text style={styles.done}>{runAction.done}</Text>}
      {/* Mounted only while open, like the other sheets, so its site list is
          not fetched on every visit to the money screen. */}
      {runOpen ? (
        <BillingRunSheet
          action={runAction}
          initialSiteId={params.site_id ?? null}
          onClose={() => setRunOpen(false)}
          onDone={state.reload}
        />
      ) : null}

      <FilterButton activeCount={activeFilters} onPress={() => setFilterOpen(true)} />
      <FilterSheet
        visible={filterOpen}
        activeCount={activeFilters}
        onApply={applyPeriod}
        onClear={clearPeriod}
        onClose={() => setFilterOpen(false)}
      >
        {/* An empty date still means every date, so each can be cleared. */}
        <DateField
          label="מתאריך"
          value={draftFrom}
          onChange={setDraftFrom}
          placeholder="הכול"
          clearable
        />
        <DateField
          label="עד תאריך"
          value={draftTo}
          onChange={setDraftTo}
          placeholder="הכול"
          clearable
        />
      </FilterSheet>

      <Loaded state={state} notFound="נתוני הכספים לא נטענו.">
        {(dashboard) => (
          <>
            <Text style={styles.hint}>
              {dashboard.period.from === null && dashboard.period.to === null
                ? 'הפעילות מוצגת לכל התקופה. החובות הפתוחים תמיד מלאים ואינם מוגבלים לחלון.'
                : `פעילות בין ${formatIsoDate(dashboard.period.from ?? '')} ל־${formatIsoDate(dashboard.period.to ?? '')}. החובות הפתוחים אינם מוגבלים לחלון.`}
            </Text>

            {/* The counters: each opens the list composing it. What customers
                owe and the credits some hold are shown apart, never netted. */}
            <ListRow
              title={`חובות פתוחים · ${formatMoney(dashboard.receivables.owed_total)}`}
              line2={`${hebrewCount(dashboard.receivables.owed_site_count, 'סניף אחד חייב', 'סניפים חייבים')} · חיובים שלא שולמו כולל מע״מ, בניכוי זיכויי אותו סניף`}
              onPress={() => router.push(`/staff/finance/lists/debts${periodQuery()}`)}
            />
            {dashboard.receivables.credit_site_count > 0 ? (
              <ListRow
                title={`יתרות זכות · ${formatMoney(dashboard.receivables.credit_total)}`}
                line2={`${hebrewCount(dashboard.receivables.credit_site_count, 'סניף אחד שזיכוייו עולים על מה שלא שולם', 'סניפים שזיכוייהם עולים על מה שלא שולם')} · לא מקוזז מהחובות`}
                onPress={() => router.push(`/staff/finance/lists/credits${periodQuery()}`)}
              />
            ) : null}
            <ListRow
              title={`תקבולים בתקופה · ${formatMoney(dashboard.receipts.total)}`}
              line2={`${hebrewCount(dashboard.receipts.payment_count, 'תשלום אחד שהתקבל בפועל', 'תשלומים שהתקבלו בפועל')}`}
              onPress={() => router.push(`/staff/finance/lists/receipts${periodQuery()}`)}
            />
            <ListRow
              title={`זיכויים שהונפקו · ${formatMoney(dashboard.credit_notes.issued_total)}`}
              line2={`${hebrewCount(dashboard.credit_notes.issued_count, 'זיכוי אחד בתקופה', 'זיכויים בתקופה')} · לחיצה פותחת את כל הזיכויים, כולל הכלליים`}
              onPress={() => router.push('/staff/finance/credit-notes')}
            />
            <ListRow
              title={`הוצאות שנרשמו · ${formatMoney(dashboard.expenses.total)}`}
              line2="בתקופה שנבחרה — נרשם, לא בהכרח שולם · הפירוט במסך ההוצאות"
              onPress={() => router.push('/staff/expenses')}
            />
            <ListRow
              title={`צפי חיובים חודשי · ${formatMoney(dashboard.expected_billing.next_period.monthly_total)}`}
              line2={`ל${formatMonth(dashboard.expected_billing.next_period.period_start)} · ${hebrewCount(dashboard.expected_billing.next_period.plan_count, 'מסלול אחד שיהיה בתוקף', 'מסלולים שיהיו בתוקף')} בראשון לחודש · בלי לידים והצעות`}
              onPress={() => router.push('/staff/finance/forecast')}
            />

            <ActionRow
              title="כל החיובים שלא שולמו"
              explanation="לקוח, סניף וכל חיוב פתוח, עם סינון לפי תקופה, סוג ולקוח"
              onPress={() => router.push('/staff/finance/charges')}
            />

            <SectionTitle>לפי לקוח</SectionTitle>
            <Text style={styles.hint}>
              כל לקוח עם יתרה פתוחה, החוב הגדול תחילה. לחיצה פותחת את הכספים של הלקוח.
            </Text>
            {dashboard.receivables.by_site.length === 0 ? (
              <Text style={styles.hint}>אין יתרות פתוחות.</Text>
            ) : (
              customerRows(dashboard.receivables.by_site, sites.data, lateCustomerIds).map(
                (row) => (
                  <ListRow
                    key={row.key}
                    title={row.name}
                    {...(row.overdue ? { badge: 'באיחור בתשלום', badgeTone: 'sos' as const } : {})}
                    line2={`${customerBalanceLine(row.balance)} · ${hebrewCount(row.openSiteCount, 'סניף אחד', 'סניפים')}`}
                    onPress={() => {
                      if (row.routeSiteId !== null) {
                        router.push(`/staff/finance/sites/${row.routeSiteId}`);
                      } else if (row.customerId !== null) {
                        router.push(`/staff/finance/customers/${row.customerId}`);
                      }
                    }}
                  />
                ),
              )
            )}

            {/* What was billed in the window, by type — not what was received. */}
            <CollapsedRow
              title={`חיובים שנוצרו לפי סוג (${String(dashboard.charges.by_type.length)})`}
            >
              {dashboard.charges.by_type.length === 0 ? (
                <Text style={styles.hint}>לא הונפקו חיובים בתקופה הזו.</Text>
              ) : (
                dashboard.charges.by_type.map((row) => (
                  <ListRow
                    key={`${row.charge_type}-${row.status}`}
                    title={labelFor(CHARGE_TYPE_LABELS, row.charge_type)}
                    badge={labelFor(CHARGE_STATUS_LABELS, row.status)}
                    line2={`${hebrewCount(row.charge_count, 'חיוב אחד', 'חיובים')} · ${formatMoney(row.net_total)} לפני מע״מ · מע״מ ${formatMoney(row.vat_total)}`}
                  />
                ))
              )}
            </CollapsedRow>
          </>
        )}
      </Loaded>
    </ScrollView>
  );
}

/**
 * Issues the charges for a month, from its sheet — after showing exactly what
 * would be issued (finding 14, owner approval 2026-10-01). The button first
 * reads GET /billing/preview, which is the run itself rolled back, and puts
 * its numbers in a ConfirmDialog; only the confirmation issues anything, and
 * nothing to issue is said in words instead of an empty run. Safe to repeat:
 * the run reports what it skipped as already billed. The automatic monthly
 * run does not pass through here.
 */
function BillingRunSheet({
  action,
  initialSiteId,
  onClose,
  onDone,
}: {
  action: ReturnType<typeof useAction>;
  initialSiteId: string | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const { api } = useSession();
  const sites = useSites(api);
  const [periodStart, setPeriodStart] = useState('');
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [siteId, setSiteId] = useState<string | null>(initialSiteId);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewReference, setPreviewReference] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<BillingPreviewResult | null>(null);
  const [nothingToIssue, setNothingToIssue] = useState(false);
  // A multi-branch business picked without its branch must not run as "all".
  const scopeUnresolved = customerId !== null && siteId === null;

  const askFirst = () => {
    setPreviewBusy(true);
    setPreviewError(null);
    setPreviewReference(null);
    setNothingToIssue(false);
    previewBilling(api, { period_start: optional(periodStart) ?? null, site_id: siteId })
      .then((previewed) => {
        if (previewed.charges_issued === 0) setNothingToIssue(true);
        else setConfirming(previewed);
      })
      .catch((thrown: unknown) => {
        setPreviewError(displayMessage(thrown));
        setPreviewReference(errorReference(thrown));
      })
      .finally(() => {
        setPreviewBusy(false);
      });
  };

  const confirmRun = () => {
    setConfirming(null);
    action.run(async () => {
      const result = await runBilling(api, {
        period_start: optional(periodStart),
        site_id: siteId,
      });
      onClose();
      onDone();
      return `הרצת החיובים הסתיימה לתקופה ${formatMonth(result.period.start)}: ${String(result.charges_issued)} חיובים בסך ${formatMoney(result.total_amount ?? '0.00')} לפני מע"מ (${formatMoney(result.total_with_vat ?? '0.00')} כולל מע"מ), ${String(result.already_billed)} מקורות שכבר חויבו, ${String(result.problems.length)} שלא ניתן היה לחייב.`;
    });
  };

  return (
    <BottomSheet
      visible
      title="הרצת חיובים"
      explanation="אם לא בוחרים חודש — החודש הנוכחי. לפני ההנפקה מוצג בדיוק מה יונפק, לאישור. אפשר להריץ שוב בלי חשש: מה שכבר חויב לא יחויב פעמיים."
      submitLabel="הרצת חיובים"
      cancelLabel="חזרה לכספים"
      busy={action.busy || previewBusy}
      submitDisabled={(periodStart !== '' && !isValidIsoDate(periodStart)) || scopeUnresolved}
      onSubmit={askFirst}
      onClose={onClose}
    >
      <ConfirmDialog
        visible={confirming !== null}
        title="הרצת חיובים"
        {...(confirming === null
          ? {}
          : {
              message: `להנפיק חיובים עבור ${formatMonth(confirming.period.start)}? יונפקו ${String(confirming.charges_issued)} חיובים בסך ${formatMoney(confirming.total_amount ?? '0.00')} לפני מע"מ (${formatMoney(confirming.total_with_vat ?? '0.00')} כולל מע"מ). הפעולה לא ניתנת לביטול כאן.`,
            })}
        confirmLabel="אישור והנפקה"
        busy={action.busy}
        onConfirm={confirmRun}
        onCancel={() => setConfirming(null)}
      />
      {/* Any day of the month picks the month; cleared, it is the current month. */}
      <DateField
        label="חודש החיוב (כל תאריך בתוך החודש)"
        value={periodStart}
        onChange={setPeriodStart}
        placeholder="החודש הנוכחי"
        clearable
        editable={!action.busy}
      />
      <CustomerSitePicker
        sites={sites.data ?? []}
        customerId={customerId}
        siteId={siteId}
        onPick={(next) => {
          setCustomerId(next.customerId);
          setSiteId(next.siteId);
        }}
        allLabel="כל הלקוחות — הרצה מלאה"
        disabled={action.busy}
      />
      <Note>מקור שלא ניתן היה לחייב מדווח בסיכום ההרצה ואינו נעלם בשקט.</Note>
      {nothingToIssue ? <Note>אין חיובים להנפקה.</Note> : null}
      {previewError === null ? null : (
        <ErrorPanel message={previewError} reference={previewReference} />
      )}
      {action.error === null ? null : (
        <ErrorPanel message={action.error} reference={action.reference} />
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  done: {
    fontSize: T.body,
    fontFamily: nativeFonts.body.semibold,
    color: palette.successText,
    textAlign: 'right',
  },
});
