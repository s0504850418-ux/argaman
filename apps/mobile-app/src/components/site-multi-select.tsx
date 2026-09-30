import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Check } from 'lucide-react-native';

import type { SiteSummary } from '@argaman/api-client';
import { SearchField } from '@argaman/mobile-core';

import { fieldProfile, nativeFonts, palette, radii } from '@argaman/design-tokens';

const T = fieldProfile.text;

/**
 * Choosing several sites (round 2c item 6): a search box and check rows,
 * replacing the open row of selection chips. The chosen set is the caller's
 * — an unchosen site is a revoked site, which is the honest way to show a
 * permission set — and this only draws it and reports taps.
 */
export function SiteMultiSelect({
  sites,
  chosen,
  onToggle,
  disabled = false,
}: {
  sites: readonly SiteSummary[];
  chosen: readonly string[];
  onToggle: (siteId: string) => void;
  disabled?: boolean;
}) {
  const [query, setQuery] = useState('');
  const needle = query.trim();
  const shown =
    needle === ''
      ? sites
      : sites.filter(
          (site) =>
            site.name.includes(needle) ||
            site.address.includes(needle) ||
            site.customer_name.includes(needle),
        );

  return (
    <View style={styles.box}>
      {sites.length > 6 ? <SearchField value={query} onChangeText={setQuery} /> : null}
      {shown.length === 0 ? (
        <Text style={styles.hint}>אין סניפים שמתאימים לחיפוש.</Text>
      ) : (
        shown.map((site) => {
          const active = chosen.includes(site.id);
          return (
            <Pressable
              key={site.id}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: active, disabled }}
              disabled={disabled}
              onPress={() => onToggle(site.id)}
              style={({ pressed }) => [
                styles.row,
                active ? styles.rowActive : null,
                pressed ? styles.pressed : null,
              ]}
            >
              <View style={styles.body}>
                <Text style={styles.name}>{site.name}</Text>
                <Text style={styles.hint}>{site.address}</Text>
              </View>
              {active ? <Check color={palette.blueDeep} size={18} /> : null}
            </Pressable>
          );
        })
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: 6 },
  row: {
    minHeight: 48,
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: palette.line,
    backgroundColor: palette.white,
  },
  rowActive: { borderColor: palette.skyBorder, backgroundColor: palette.sky },
  pressed: { opacity: 0.85 },
  body: { flex: 1, gap: 2 },
  name: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7 },
});
