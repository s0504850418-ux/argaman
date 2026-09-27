import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { getFinancialDashboard, runBilling } from '@argaman/api-client';
import { isValidIsoDate } from '@argaman/business-rules';
import {
  Badge,
  Button,
  Card,
  Field,
  Note,
  Row,
  SectionTitle,
  formatInstant,
  formatIsoDate,
  formatMoney,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import {
  CHARGE_STATUS_LABELS,
  CHARGE_TYPE_LABELS,
  PLAN_TYPE_LABELS,
  labelFor,
} from '@argaman/shared-types';

import { FormCard, Heading, Loaded, OwnerOnly, Picker } from '@/components/staff-ui';
import { optional, siteLabel, useAction, useSites } from '@/lib/staff';

/**
 * The money screen: what is owed, what was received, what was billed, what
 * is expected, what was spent.
 *
 * Every figure is one the documents define, and there are no others. No
 * margin, no trend, no forecast: an invented figure would be read as fact the
 * moment it appeared next to a real one. Management only, at the API and in
 * the database; the office is told so in words.
 */
export default function StaffFinanceScreen() {
  return (
    <OwnerOnly>
      <FinanceDashboard />
    </OwnerOnly>
  );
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

  const [from, setFrom] = useState(initialFrom);
  const [to, setTo] = useState(initialTo);
  const [applied, setApplied] = useState<{ from?: string | undefined; to?: string | undefined }>({
    from: initialFrom === '' ? undefined : initialFrom,
    to: initialTo === '' ? undefined : initialTo,
  });

  const load = useCallback(() => getFinancialDashboard(api, applied), [api, applied]);
  const state = useAsync(load, [api, applied]);
  // A row of the owner's "not billed" list opens the run with its site chosen
  // (owner instruction, 2026-09-27, evening); nothing is issued until sent.
  const [running, setRunning] = useState(params.run === '1');

  const apply = () => {
    setApplied({
      from: isValidIsoDate(from) ? from : undefined,
      to: isValidIsoDate(to) ? to : undefined,
    });
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      {/* Opens at the top of the screen (owner instruction, part F); the run's result stays in it. */}
      <Button
        label={running ? 'סגירה' : 'הרצת חיובים'}
        tone={running ? 'secondary' : 'primary'}
        onPress={() => setRunning((value) => !value)}
      />
      {running ? (
        <BillingRunCard onDone={state.reload} initialSiteId={params.site_id ?? null} />
      ) : null}

      <Field label="מתאריך (YYYY-MM-DD, ריק = הכול)" value={from} onChangeText={setFrom} />
      <Field label="עד תאריך (YYYY-MM-DD, ריק = הכול)" value={to} onChangeText={setTo} />
      <Button label="הצגה" tone="secondary" onPress={apply} />

      <Loaded state={state} notFound="נתוני הכספים לא נטענו.">
        {(dashboard) => (
          <>
            <Text style={styles.hint}>
              {dashboard.period.from === null && dashboard.period.to === null
                ? 'הפעילות מוצגת לכל התקופה. החובות הפתוחים תמיד מלאים ואינם מוגבלים לחלון.'
                : `פעילות בין ${formatIsoDate(dashboard.period.from ?? '')} ל־${formatIsoDate(dashboard.period.to ?? '')}. החובות הפתוחים אינם מוגבלים לחלון.`}
            </Text>

            <Card>
              <Row
                label="חובות פתוחים"
                value={formatMoney(dashboard.receivables.outstanding_balance)}
              />
              <Text style={styles.hint}>
                חיובים שטרם שולמו, כולל מע״מ, בניכוי זיכויים — נכון לעכשיו
              </Text>
            </Card>
            <Card>
              <Row label="תקבולים בתקופה" value={formatMoney(dashboard.receipts.total)} />
              <Text style={styles.hint}>
                {String(dashboard.receipts.payment_count)} תשלומים שהתקבלו בפועל
              </Text>
            </Card>
            <Card>
              <Row
                label="צפי חיובים חודשי"
                value={formatMoney(dashboard.expected_billing.monthly_total)}
              />
              <Text style={styles.hint}>
                {String(dashboard.expected_billing.plan_count)} מסלולים בתוקף · בלי לידים והצעות
              </Text>
            </Card>
            <Card>
              <Row
                label="זיכויים שהונפקו"
                value={formatMoney(dashboard.credit_notes.issued_total)}
              />
              <Text style={styles.hint}>
                {String(dashboard.credit_notes.issued_count)} זיכויים בתקופה
              </Text>
            </Card>
            <Card onPress={() => router.push('/staff/expenses')}>
              <Row label="הוצאות שנרשמו" value={formatMoney(dashboard.expenses.total)} />
              <Text style={styles.hint}>בתקופה שנבחרה — נרשם, לא בהכרח שולם</Text>
            </Card>

            <Heading
              title="חובות פתוחים לפי סניף"
              description="רק סניפים שהונפק להם חיוב מופיעים כאן."
            />
            {dashboard.receivables.by_site.length === 0 ? (
              <Text style={styles.hint}>אין יתרות פתוחות.</Text>
            ) : (
              dashboard.receivables.by_site.map((row) => (
                <Card
                  key={row.site_id}
                  onPress={() => router.push(`/staff/finance/sites/${row.site_id}`)}
                >
                  <Row label={row.site_name} value={formatMoney(row.outstanding_balance)} />
                </Card>
              ))
            )}

            <Heading
              title="חיובים שנוצרו, לפי סוג"
              description="מה חויב בתקופה — לא מה שהתקבל. התקבולים ברשימה הבאה."
            />
            {dashboard.charges.by_type.length === 0 ? (
              <Text style={styles.hint}>לא הונפקו חיובים בתקופה הזו.</Text>
            ) : (
              dashboard.charges.by_type.map((row) => (
                <Card key={`${row.charge_type}-${row.status}`}>
                  <Text style={styles.title}>{labelFor(CHARGE_TYPE_LABELS, row.charge_type)}</Text>
                  <Badge label={labelFor(CHARGE_STATUS_LABELS, row.status)} />
                  <Row label="כמות" value={String(row.charge_count)} />
                  <Row label="סכום לפני מע״מ" value={formatMoney(row.net_total)} />
                  <Row label="מע״מ" value={formatMoney(row.vat_total)} />
                </Card>
              ))
            )}

            <Heading
              title="תקבולים"
              description="כסף שהתקבל בפועל בתקופה, מתוך יומן התשלומים. כל שורה נפתחת לחיוב ששולם."
            />
            {dashboard.receipts.items.length === 0 ? (
              <Text style={styles.hint}>לא התקבלו תשלומים בתקופה הזו.</Text>
            ) : (
              dashboard.receipts.items.map((row) => (
                <Card
                  key={row.id}
                  onPress={() =>
                    router.push(`/staff/finance/sites/${row.site_id}/${row.charge_id}`)
                  }
                >
                  <Text style={styles.title}>{row.site_name}</Text>
                  <Row label="התקבל" value={formatInstant(row.paid_at)} />
                  <Row label="סכום" value={formatMoney(row.amount)} />
                  <Row label="אמצעי" value={row.method} />
                </Card>
              ))
            )}

            <Heading
              title="צפי חיובים חודשי"
              description={`המחיר החודשי של כל מסלול בתוקף נכון ל־${formatIsoDate(dashboard.expected_billing.as_of)}, על סניף פעיל — מה שהרצת החיובים תנפיק בראשון לחודש. לידים והצעות מחיר אינם נספרים.`}
            />
            {dashboard.expected_billing.by_site.length === 0 ? (
              <Text style={styles.hint}>אין מסלולים בתוקף.</Text>
            ) : (
              dashboard.expected_billing.by_site.map((row) => (
                <Card
                  key={row.plan_id}
                  onPress={() => router.push(`/staff/customers/${row.site_id}`)}
                >
                  <Text style={styles.title}>{row.site_name}</Text>
                  <Row label="סוג המסלול" value={labelFor(PLAN_TYPE_LABELS, row.plan_type)} />
                  <Row label="מחיר חודשי" value={formatMoney(row.monthly_price)} />
                  <Row label="בתוקף מ־" value={formatIsoDate(row.valid_from)} />
                  <Row label="נספר" value={row.billable ? 'כן' : 'לא — מחיר אפס'} />
                </Card>
              ))
            )}

            <Heading title="הוצאות לפי קטגוריה" />
            {dashboard.expenses.by_category.length === 0 ? (
              <Text style={styles.hint}>לא נרשמו הוצאות בתקופה הזו.</Text>
            ) : (
              dashboard.expenses.by_category.map((row) => (
                <Card key={row.category_name}>
                  <Row label={row.category_name} value={formatMoney(row.total)} />
                  <Text style={styles.hint}>{String(row.expense_count)} הוצאות</Text>
                </Card>
              ))
            )}
          </>
        )}
      </Loaded>
    </ScrollView>
  );
}

/**
 * Issues the charges for a month. Safe to repeat: the run reports what it
 * skipped as already billed rather than silently doing nothing.
 */
function BillingRunCard({
  onDone,
  initialSiteId,
}: {
  onDone: () => void;
  initialSiteId: string | null;
}) {
  const { api } = useSession();
  const sites = useSites(api);
  const action = useAction();
  const [periodStart, setPeriodStart] = useState('');
  const [siteId, setSiteId] = useState<string | null>(initialSiteId);

  const run = () => {
    action.run(async () => {
      const result = await runBilling(api, {
        period_start: optional(periodStart),
        site_id: siteId,
      });
      onDone();
      return `הרצת החיובים הסתיימה: ${String(result.charges_issued)} חיובים חדשים, ${String(result.already_billed)} מקורות שכבר חויבו, ${String(result.problems.length)} מקורות שלא ניתן היה לחייב.`;
    });
  };

  return (
    <>
      <SectionTitle>הרצת חיובים</SectionTitle>
      <FormCard
        title="הנפקת חיובים לחודש"
        description="אם לא בוחרים חודש — החודש הנוכחי. אפשר להריץ שוב בלי חשש: מה שכבר חויב לא יחויב פעמיים."
        action={action}
        submitLabel="הרצת חיובים"
        onSubmit={run}
        disabled={periodStart !== '' && !isValidIsoDate(periodStart)}
      >
        <Field
          label="חודש החיוב (כל תאריך בתוך החודש, YYYY-MM-DD; ריק = החודש הנוכחי)"
          value={periodStart}
          onChangeText={setPeriodStart}
          editable={!action.busy}
        />
        <Picker
          label="סניף"
          emptyLabel="כל הסניפים"
          options={(sites.data ?? []).map((site) => ({ value: site.id, label: siteLabel(site) }))}
          value={siteId}
          onChange={setSiteId}
          disabled={action.busy}
        />
      </FormCard>
      <Note>מקור שלא ניתן היה לחייב מדווח בסיכום ההרצה ואינו נעלם בשקט.</Note>
    </>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: '#faf9fb', paddingBottom: 32 },
  title: { fontSize: 16, fontWeight: '600', textAlign: 'right' },
  hint: { fontSize: 13, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
