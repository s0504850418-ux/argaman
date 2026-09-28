import { StyleSheet, Text, View } from 'react-native';

import type { MaintenanceCatalog } from '@argaman/api-client';
import { maintenanceTierSummary } from '@argaman/client-core';
import { Card, Row, SectionTitle, formatMoney } from '@argaman/mobile-core';

import { fieldProfile, nativeFonts } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * The maintenance catalog as a technician reads it (DECISIONS.md §36): each
 * tier, what it is worth and what it includes; the surcharges; the reasons an
 * emergency call is for. Only what is offered — retired rows are left out.
 */
export function MaintenanceCatalogView({ catalog }: { catalog: MaintenanceCatalog }) {
  const tiers = catalog.tiers.filter((tier) => tier.is_active);
  const surcharges = catalog.surcharges.filter((row) => row.is_active);
  const reasons = catalog.sos_reasons.filter((row) => row.is_active);

  return (
    <>
      {tiers.map((tier) => (
        <Card key={tier.id}>
          <Text style={styles.title}>{tier.name}</Text>
          <Text style={styles.summary}>{maintenanceTierSummary(tier)}</Text>
          <View style={styles.items}>
            {tier.items
              .filter((item) => item.is_active)
              .map((item) => (
                <Text key={item.id} style={styles.item}>
                  • {item.name}
                  {item.limit_note === null ? '' : ` (${item.limit_note})`}
                </Text>
              ))}
          </View>
        </Card>
      ))}

      {surcharges.length === 0 ? null : (
        <>
          <SectionTitle>תוספות במחיר קבוע</SectionTitle>
          <Card>
            {surcharges.map((row) => (
              <Row key={row.id} label={row.name} value={`${formatMoney(row.amount)} לפני מע״מ`} />
            ))}
          </Card>
        </>
      )}

      {reasons.length === 0 ? null : (
        <>
          <SectionTitle>עילות לקריאת חירום</SectionTitle>
          <Card>
            <Text style={styles.summary}>עד 3 שעות הגעה, שעת עבודה ראשונה כלולה, 07:00–21:00.</Text>
            {reasons.map((row) => (
              <Text key={row.id} style={styles.item}>
                • {row.name}
              </Text>
            ))}
          </Card>
        </>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  summary: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  items: { marginTop: 6, gap: 2 },
  item: { fontSize: T.help, textAlign: 'right', lineHeight: 21 },
});
