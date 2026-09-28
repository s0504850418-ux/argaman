import { useCallback, useState } from 'react';
import type { ReactNode } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { search } from '@argaman/api-client';
import {
  Badge,
  Button,
  Card,
  Chip,
  Field,
  Note,
  Row,
  formatInstant,
  formatIsoDate,
  formatLocalTime,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import {
  LEAD_SOURCE_LABELS,
  LEAD_STAGE_LABELS,
  SITE_STATUS_LABELS,
  TICKET_PRIORITY_LABELS,
  TICKET_STATUS_LABELS,
  VISIT_STATUS_LABELS,
  labelFor,
} from '@argaman/shared-types';

import { PhoneLink } from '@/components/phone-link';
import { Heading, Loaded, OwnerOnly } from '@/components/staff-ui';
import { orDash } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One term, five kinds of answer, as the web's `/search`.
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
 * Every row opens its record on this surface. A customer opens the customer
 * card (the web's table leaves it unlinked, from before the card existed); a
 * lead that became a customer also offers the site it became, because that is
 * usually what somebody searching an old company name is looking for.
 *
 * The endpoint has no cursor: it answers up to ten of each kind, the same
 * answer the web shows.
 */
const MINIMUM_TERM = 2;

export default function StaffSearchScreen() {
  return (
    <OwnerOnly>
      <Search />
    </OwnerOnly>
  );
}

function Search() {
  const [draft, setDraft] = useState('');
  const [term, setTerm] = useState('');
  const submit = () => setTerm(draft.trim());

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Field label="חיפוש" value={draft} onChangeText={setDraft} onSubmitEditing={submit} />
      <Button label="חיפוש" onPress={submit} />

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
            <Heading
              title={`חיפוש · ${term}`}
              description={`${String(total)} תוצאות. ההתאמה היא הכלה מדויקת של הטקסט, ללא תווים כלליים.`}
            />

            <Group title="לקוחות" rows={results.customers} empty="אין לקוחות שמתאימים לחיפוש.">
              {(row) => (
                <Card key={row.id} onPress={() => router.push(`/staff/customers/c/${row.id}`)}>
                  <Text style={styles.title}>{row.name}</Text>
                  <Row label="שם רשמי" value={orDash(row.legal_name)} />
                  <Row label="סניפים" value={String(row.site_count)} />
                  {/* A customer's statuses are a site's, so the one map names both. */}
                  <Badge label={labelFor(SITE_STATUS_LABELS, row.status)} />
                </Card>
              )}
            </Group>

            <Group title="סניפים" rows={results.sites} empty="אין סניפים שמתאימים לחיפוש.">
              {(row) => (
                <Card key={row.id} onPress={() => router.push(`/staff/customers/${row.id}`)}>
                  <Text style={styles.title}>{row.name}</Text>
                  <Row label="לקוח" value={row.customer_name} />
                  <Row label="כתובת" value={row.address} />
                  <Badge label={labelFor(SITE_STATUS_LABELS, row.status)} />
                </Card>
              )}
            </Group>

            <Group title="לידים" rows={results.leads} empty="אין לידים שתואמים.">
              {(row) => (
                <Card key={row.id} onPress={() => router.push(`/staff/crm/leads/${row.id}`)}>
                  <Text style={styles.title}>{row.business_name}</Text>
                  <Row label="איש קשר" value={orDash(row.contact_name)} />
                  <Row label="טלפון" value={<PhoneLink phone={row.phone} />} />
                  <Row label="שלב" value={labelFor(LEAD_STAGE_LABELS, row.stage)} />
                  <Row label="מקור" value={labelFor(LEAD_SOURCE_LABELS, row.source)} />
                  {row.converted_site_id === null ? (
                    <Row label="הומר" value="—" />
                  ) : (
                    <Chip
                      label="כרטיס הסניף"
                      active={false}
                      role="button"
                      onPress={() => router.push(`/staff/customers/${row.converted_site_id ?? ''}`)}
                    />
                  )}
                </Card>
              )}
            </Group>

            <Group title="קריאות" rows={results.tickets} empty="אין קריאות שמתאימות לחיפוש.">
              {(row) => (
                <Card key={row.id} onPress={() => router.push(`/staff/tickets/${row.id}`)}>
                  <Text style={styles.title}>{row.title}</Text>
                  <Row label="סניף" value={row.site_name} />
                  <Row label="דחיפות" value={labelFor(TICKET_PRIORITY_LABELS, row.priority)} />
                  <Row label="נפתחה" value={formatInstant(row.created_at)} />
                  <Badge label={labelFor(TICKET_STATUS_LABELS, row.status)} />
                </Card>
              )}
            </Group>

            <Group title="ביקורים" rows={results.visits} empty="אין ביקורים שמתאימים לחיפוש.">
              {(row) => (
                <Card key={row.id} onPress={() => router.push(`/staff/visits/${row.id}`)}>
                  <Text style={styles.title}>
                    {formatIsoDate(row.scheduled_date)} {formatLocalTime(row.scheduled_start_time)}
                  </Text>
                  <Row label="סניף" value={row.site_name} />
                  <Badge label={labelFor(VISIT_STATUS_LABELS, row.status)} />
                </Card>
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
