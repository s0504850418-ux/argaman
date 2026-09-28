import { useCallback } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { getSiteContractTerms, getSitePlan } from '@argaman/api-client';
import { sosFeeNotice } from '@argaman/client-core';
import { nativeFonts, palette, radii } from '@argaman/design-tokens';
import { formatMoney, useAsync, useSession, useUiProfile } from '@argaman/mobile-core';

/**
 * "קריאת חירום היא בתשלום", before the call is sent (owner instruction,
 * round 2a item 2, 2026-09-29) — the web's `SosFeeNotice`. The figure comes
 * from reads the caller already holds (client-core `sosFeeNotice`): the owner
 * the contract and the plan, the account owner the plan, a site employee no
 * figure. A read that fails leaves the warning without its figure.
 */
export function SosFeeNoticeCard({ siteId }: { siteId: string | null }) {
  const { api, actor } = useSession();
  const profile = useUiProfile();
  const readsPlan =
    actor?.actor_type === 'employee'
      ? actor.role === 'owner_admin' || actor.role === 'office_staff'
      : actor?.role === 'primary_account_owner';
  const readsContract = actor?.actor_type === 'employee' && actor.role === 'owner_admin';

  const load = useCallback(async () => {
    if (siteId === null) return null;
    const [plan, terms] = await Promise.all([
      readsPlan ? getSitePlan(api, siteId).catch(() => null) : Promise.resolve(null),
      readsContract ? getSiteContractTerms(api, siteId).catch(() => null) : Promise.resolve(null),
    ]);
    return { plan, terms };
  }, [api, siteId, readsPlan, readsContract]);
  const read = useAsync(load, [api, siteId, readsPlan, readsContract]);

  if (siteId === null) return null;
  const plan = read.data?.plan ?? null;
  const terms = read.data?.terms ?? null;
  const notice = sosFeeNotice({
    ...(plan === null ? {} : { planRate: plan.current?.sos_hourly_rate ?? null }),
    ...(terms === null ? {} : { contractRate: terms.current?.agreed_sos_rate ?? null }),
    formatMoney,
  });

  return (
    <View style={styles.box} accessibilityRole="summary">
      <Text style={[styles.title, { fontSize: profile.text.body }]} accessibilityRole="header">
        {notice.title}
      </Text>
      {notice.lines.map((line) => (
        <Text key={line} style={[styles.line, { fontSize: profile.text.help }]}>
          {line}
        </Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: 4,
    padding: 12,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: palette.gold,
    backgroundColor: palette.tint,
  },
  title: {
    fontFamily: nativeFonts.heading.bold,
    color: palette.warnText,
    textAlign: 'right',
  },
  line: {
    fontFamily: nativeFonts.body.regular,
    color: palette.warnText,
    textAlign: 'right',
  },
});
