import { useCallback } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { getSite, getSitePlan, listSiteCharges } from '@argaman/api-client';
import type { SiteCharges, SitePlanHistory, SiteSummary } from '@argaman/api-client';
import { addMonthsToIsoDate } from '@argaman/business-rules';
import { balanceDisplay } from '@argaman/client-core';
import { asBranded } from '@argaman/shared-types';
import type { IsoDate } from '@argaman/shared-types';
import {
  ActionRow,
  FactsCard,
  Row,
  formatIsoDate,
  formatMoney,
  useAsync,
  useSession,
} from '@argaman/mobile-core';

import { Loaded, OwnerOnly } from '@/components/staff-ui';
import { PAGE_LIMIT, pageCount, siteLabel } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One site's money, as the entity template (round 2c): the facts in one card
 * — the balance, what the plan bills each month, when the next run bills —
 * and the ways deeper in as rows. The charges, the receipts and the forecast
 * are each their own screen.
 *
 * The balance is the site's whole balance, computed by the server: every
 * unpaid charge including VAT, less every credit note. Nothing here adds
 * money up.
 */
export default function StaffSiteMoneyScreen() {
  return (
    <OwnerOnly>
      <SiteMoney />
    </OwnerOnly>
  );
}

interface SiteMoneyPage {
  site: SiteSummary | null;
  plan: SitePlanHistory | null;
  /** The first page of every charge: the balance and a floor count. */
  charges: SiteCharges;
  /** The first page of the paid ones: a floor count of the receipts. */
  paid: SiteCharges | null;
}

/**
 * The next billing run's date — the first of the month after the server's
 * business date (billing is in advance, DECISIONS.md §2) — when a plan
 * version will be in force that day. Null says the fact is not shown.
 */
function nextBillingDate(plan: SitePlanHistory | null): string | null {
  if (plan === null) return null;
  const nextStart = addMonthsToIsoDate(
    asBranded<IsoDate>(`${plan.business_date.slice(0, 7)}-01`),
    1,
  );
  const current = plan.current;
  if (current !== null && (current.valid_to === null || current.valid_to > nextStart)) {
    return nextStart;
  }
  const upcoming = plan.upcoming;
  if (upcoming !== null && upcoming.valid_from <= nextStart) return nextStart;
  return null;
}

function SiteMoney() {
  const { api } = useSession();
  const router = useRouter();
  const { siteId } = useLocalSearchParams<{ siteId: string }>();

  const load = useCallback(async (): Promise<SiteMoneyPage> => {
    // Each read fails on its own: a refused read costs its fact, not the screen.
    const [site, plan, charges, paid] = await Promise.all([
      getSite(api, siteId).catch(() => null),
      getSitePlan(api, siteId).catch(() => null),
      listSiteCharges(api, siteId, { limit: PAGE_LIMIT }),
      listSiteCharges(api, siteId, { status: 'paid', limit: PAGE_LIMIT }).catch(() => null),
    ]);
    return { site, plan, charges, paid };
  }, [api, siteId]);
  const state = useAsync(load, [api, siteId]);

  return (
    <Loaded state={state} notFound="כספי הסניף לא נטענו.">
      {(page) => <SiteMoneyBody page={page} siteId={siteId} push={router.push} />}
    </Loaded>
  );
}

function SiteMoneyBody({
  page,
  siteId,
  push,
}: {
  page: SiteMoneyPage;
  siteId: string;
  push: (href: string) => void;
}) {
  const { site, plan, charges, paid } = page;
  const shown = balanceDisplay(charges.outstanding_balance, {
    owed: 'יתרה פתוחה של הסניף',
    credit: 'יתרת זכות של הסניף',
  });
  const nextBilling = nextBillingDate(plan);
  const chargesCount = pageCount(charges.items, charges.next_cursor);
  const receiptsCount = paid === null ? null : pageCount(paid.items, paid.next_cursor);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      {site === null ? null : <Text style={styles.heading}>{siteLabel(site)}</Text>}

      <FactsCard>
        <Row label={shown.label} value={formatMoney(shown.amount)} />
        <Row
          label="חיוב חודשי לפי המסלול"
          value={plan?.current == null ? '—' : formatMoney(plan.current.monthly_price)}
        />
        <Row
          label="מועד החיוב הבא"
          value={nextBilling === null ? '—' : formatIsoDate(nextBilling)}
        />
      </FactsCard>
      <Text style={styles.hint}>
        {shown.inCredit
          ? 'הזיכויים של הסניף עולים על החיובים שלא שולמו, כולל מע״מ — זו יתרה לזכות הלקוח, לא חוב'
          : 'כל החיובים שלא שולמו כולל מע״מ, בניכוי הזיכויים — ולא רק מה שמוצג במסך הזה'}
      </Text>

      <ActionRow
        title={`חיובים · ${chargesCount}`}
        explanation="כל מה שחויב הסניף, לפי חודש, עם סינון"
        onPress={() => push(`/staff/finance/sites/${siteId}/charges`)}
      />
      <ActionRow
        title={receiptsCount === null ? 'תקבולים' : `תקבולים · ${receiptsCount}`}
        explanation="התשלומים שהתקבלו בפועל, כל אחד על החיוב ששולם"
        onPress={() => push(`/staff/finance/sites/${siteId}/receipts`)}
      />
      <ActionRow
        title="צפי חיובים"
        explanation="מה הרצת החיובים הבאה תנפיק לסניף הזה"
        onPress={() => push(`/staff/finance/forecast?site_id=${siteId}`)}
      />
      <ActionRow
        title="כרטיס הסניף"
        explanation="פרטי הסניף, המסלול והאנשים"
        onPress={() => push(`/staff/customers/${siteId}`)}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
