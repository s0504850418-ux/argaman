import { Fragment, useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { search } from '@argaman/api-client';
import {
  ListRow,
  Note,
  SearchField,
  formatInstant,
  formatIsoDate,
  formatLocalTime,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import {
  LEAD_STAGE_LABELS,
  SITE_STATUS_LABELS,
  TICKET_STATUS_LABELS,
  VISIT_STATUS_LABELS,
  labelFor,
} from '@argaman/shared-types';

import { Heading, Loaded } from '@/components/staff-ui';
import { orDash } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One term, five kinds of answer, as the web's `/search` (compacted round
 * 2c item 10: one search box with its icon — no heading, no button — and
 * grouped compact rows).
 *
 * Matching is a plain case-insensitive substring, so a per-cent sign is a
 * character rather than a wildcard and a search for `100%` finds the site with
 * that in its name. Nothing here is stemmed or fuzzy: over one company's
 * customers, an exact substring is both fast enough and predictable, which
 * matters more than cleverness when somebody is looking for a specific branch.
 *
 * A visit has no text of its own, so it matches on its site or its date. That
 * is what a person actually knows about one.
 *
 * Every row opens its record on this surface; a site row opens the site
 * card. A lead that became a customer also offers the site it became,
 * because that is usually what somebody searching an old company name is
 * looking for. The drawer's search box opens this screen with `?q=`.
 *
 * The matrix opens GET /search to management, the office and a senior
 * technician; on this surface that is the owner and the office (round 2c
 * item 14 gave the office the drawer's search box), so the gate here admits
 * both — the API stays the judge.
 *
 * The endpoint has no cursor: it answers up to ten of each kind, the same
 * answer the web shows.
 */
const MINIMUM_TERM = 2;

/** How long typing may rest before the term is searched, in milliseconds. */
const TYPE_REST_MS = 350;

export default function StaffSearchScreen() {
  const { actor } = useSession();
  const employee = actor?.actor_type === 'employee' ? actor : null;
  if (employee?.role === 'owner_admin' || employee?.role === 'office_staff') {
    return <Search />;
  }
  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Note>מסך זה פתוח להנהלה ולמשרד באפליקציה.</Note>
    </ScrollView>
  );
}

function Search() {
  const params = useLocalSearchParams<{ q?: string }>();
  const initial = (params.q ?? '').trim();
  const [draft, setDraft] = useState(initial);
  const [term, setTerm] = useState(initial);

  // The box filters as typed (principle 6): the term follows the typing
  // after a short rest, so the server is asked for words, not keystrokes.
  useEffect(() => {
    const timer = setTimeout(() => {
      setTerm(draft.trim());
    }, TYPE_REST_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [draft]);

  return (
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <SearchField
        value={draft}
        onChangeText={setDraft}
        placeholder="חיפוש לקוח, סניף, קריאה…"
        onSubmitEditing={() => setTerm(draft.trim())}
      />

      {term.length < MINIMUM_TERM ? (
        <Note>
          יש להזין לפחות שני תווים. תו בודד מתאים כמעט לכל דבר, ותוצאה כזו אינה אומרת דבר.
        </Note>
      ) : (
        <Results term={term} />
      )}
    </ScrollView>
  );
}

function Results({ term }: { term: string }) {
  const { api } = useSession();
  const router = useRouter();

  const load = useCallback(() => search(api, { q: term }), [api, term]);
  const state = useAsync(load, [api, term]);

  return (
    <Loaded state={state} notFound="החיפוש לא הושלם.">
      {(results) => {
        const total =
          results.customers.length +
          results.sites.length +
          results.leads.length +
          results.tickets.length +
          results.visits.length;

        return (
          <>
            <Text style={styles.hint}>
              {`${String(total)} תוצאות. ההתאמה היא הכלה מדויקת של הטקסט, ללא תווים כלליים.`}
            </Text>

            <Group title="לקוחות" rows={results.customers} empty="אין לקוחות שמתאימים לחיפוש.">
              {(row) => (
                <ListRow
                  key={row.id}
                  title={row.name}
                  badge={labelFor(SITE_STATUS_LABELS, row.status)}
                  line2={`${orDash(row.legal_name)} · ${String(row.site_count)} סניפים`}
                  onPress={() => router.push(`/staff/customers/c/${row.id}`)}
                />
              )}
            </Group>

            <Group title="סניפים" rows={results.sites} empty="אין סניפים שמתאימים לחיפוש.">
              {(row) => (
                <ListRow
                  key={row.id}
                  title={row.name}
                  badge={labelFor(SITE_STATUS_LABELS, row.status)}
                  line2={`${row.customer_name} · ${row.address}`}
                  onPress={() => router.push(`/staff/customers/${row.id}`)}
                />
              )}
            </Group>

            <Group title="לידים" rows={results.leads} empty="אין לידים שתואמים.">
              {(row) => (
                <Fragment key={row.id}>
                  <ListRow
                    title={row.business_name}
                    badge={labelFor(LEAD_STAGE_LABELS, row.stage)}
                    line2={`${orDash(row.contact_name)} · ${orDash(row.phone)}`}
                    onPress={() => router.push(`/staff/crm/leads/${row.id}`)}
                  />
                  {/* A lead that became a customer also offers the site it
                      became — usually what the searcher wanted. */}
                  {row.converted_site_id === null ? null : (
                    <ListRow
                      title="כרטיס הסניף"
                      line2={`הסניף שהליד ${row.business_name} הפך אליו`}
                      onPress={() => router.push(`/staff/customers/${row.converted_site_id ?? ''}`)}
                    />
                  )}
                </Fragment>
              )}
            </Group>

            <Group title="קריאות" rows={results.tickets} empty="אין קריאות שמתאימות לחיפוש.">
              {(row) => (
                <ListRow
                  key={row.id}
                  title={row.title}
                  badge={labelFor(TICKET_STATUS_LABELS, row.status)}
                  line2={`${row.site_name} · נפתחה ${formatInstant(row.created_at)}`}
                  onPress={() => router.push(`/staff/tickets/${row.id}`)}
                />
              )}
            </Group>

            <Group title="ביקורים" rows={results.visits} empty="אין ביקורים שמתאימים לחיפוש.">
              {(row) => (
                <ListRow
                  key={row.id}
                  title={`${formatIsoDate(row.scheduled_date)} ${formatLocalTime(row.scheduled_start_time)}`}
                  badge={labelFor(VISIT_STATUS_LABELS, row.status)}
                  line2={row.site_name}
                  onPress={() => router.push(`/staff/visits/${row.id}`)}
                />
              )}
            </Group>
          </>
        );
      }}
    </Loaded>
  );
}

/** One kind of answer: its heading, then its rows or the sentence for none. */
function Group<T>({
  title,
  rows,
  empty,
  children,
}: {
  title: string;
  rows: readonly T[];
  empty: string;
  children: (row: T) => ReactNode;
}) {
  return (
    <>
      <Heading title={title} />
      {rows.length === 0 ? <Text style={styles.hint}>{empty}</Text> : rows.map(children)}
    </>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
