import { useCallback } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { listPlanTemplates, listSites } from '@argaman/api-client';
import { ListRow, useAsync, usePagedList, useSession } from '@argaman/mobile-core';

import { OwnerOnly, PagedList } from '@/components/staff-ui';
import { PAGE_LIMIT, siteLabel } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * The sites holding one package's plan — or, at `custom`, the contracts
 * written by hand (round 2c). The list rides the sites endpoint's
 * `plan_template_id` filter; a server that does not know the filter yet
 * simply answers the unfiltered list, and the screen says what it shows.
 *
 * A site whose plan since drifted from the package's terms wears a small
 * tag, display only — the plan itself is the truth, on the site's screen.
 */
export default function StaffPlanTemplateSitesScreen() {
  return (
    <OwnerOnly>
      <TemplateSites />
    </OwnerOnly>
  );
}

function TemplateSites() {
  const { api } = useSession();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const custom = id === 'custom';

  const loadName = useCallback(async () => {
    if (custom) return 'חוזים בהתאמה אישית';
    const templates = await listPlanTemplates(api).catch(() => []);
    return templates.find((template) => template.id === id)?.name ?? null;
  }, [api, id, custom]);
  const name = useAsync(loadName, [api, id]);

  const sites = usePagedList(
    (cursor) => listSites(api, { plan_template_id: id, cursor, limit: PAGE_LIMIT }),
    [api, id],
  );

  return (
    <ScrollView contentContainerStyle={styles.content}>
      {name.data == null ? null : <Text style={styles.heading}>{name.data}</Text>}
      <Text style={styles.hint}>
        {custom
          ? 'סניפים שהמסלול שלהם נקבע בלי מסלול מהמחירון. לחיצה פותחת את כרטיס הסניף.'
          : 'הסניפים שהמסלול שלהם נוצר מהמסלול הזה. לחיצה פותחת את כרטיס הסניף.'}
      </Text>

      <PagedList
        state={sites}
        empty={custom ? 'אין חוזים בהתאמה אישית.' : 'אין סניפים במסלול הזה.'}
        notLoaded="הסניפים לא נטענו."
      >
        {(items) =>
          items.map((site) => (
            <ListRow
              key={site.id}
              title={siteLabel(site)}
              {...(site.plan_matches_template === false ? { badge: 'תנאים שונים מהמסלול' } : {})}
              line2={site.address}
              onPress={() => router.push(`/staff/customers/${site.id}`)}
            />
          ))
        }
      </PagedList>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
