import { useCallback } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { getSos } from '@argaman/api-client';
import {
  Badge,
  Button,
  Card,
  ErrorPanel,
  Loading,
  Note,
  Row,
  SectionTitle,
  formatInstant,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import {
  SOS_ARRIVAL_SLA_HOURS,
  SOS_STATUS_LABELS,
  SOS_TEST_CALL_EXPLANATION,
  SOS_TEST_CALL_LABEL,
  labelFor,
} from '@argaman/shared-types';

import { missedArrivalTarget, sosTimeline } from '@argaman/client-core';

import { nativeFonts, palette, portalProfile } from '@argaman/design-tokens';

const T = portalProfile.text;
/**
 * One emergency, and where it has got to.
 *
 * The timeline is built from the request's own timestamps rather than from the
 * escalation journal. That journal records internal handling — who a call was
 * passed to and why — and no customer-side policy grants it, so the API does
 * not return one here. What is shown is what the customer asked: has somebody
 * taken it, are they on the way, have they arrived.
 *
 * Nothing on this screen is an action. A customer does not claim, escalate or
 * resolve an emergency; those belong to the technician working it. Closing it
 * from here would mean the person waiting decides when the work is finished.
 */
export default function SosDetailScreen() {
  const { api } = useSession();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string }>();
  const sosId = params.id;

  const load = useCallback(() => getSos(api, sosId), [api, sosId]);
  const state = useAsync(load, [api, sosId]);

  if (state.loading) return <Loading />;

  if (state.error !== null || state.data === null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel
          message={state.error ?? 'קריאת החירום לא נמצאה.'}
          reference={state.errorReference}
          onRetry={state.reload}
        />
      </View>
    );
  }

  const sos = state.data;
  const steps = sosTimeline(sos);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>{sos.site_name}</Text>
      <Badge label={labelFor(SOS_STATUS_LABELS, sos.status)} />
      {sos.test_mode === true ? <Badge label={SOS_TEST_CALL_LABEL} /> : null}
      {sos.test_mode === true ? <Text style={styles.body}>{SOS_TEST_CALL_EXPLANATION}</Text> : null}

      <Card>
        <Row label="נפתחה" value={formatInstant(sos.requested_at)} />
        {sos.commitment_starts_at !== undefined && sos.commitment_starts_at !== sos.requested_at ? (
          <Row
            label="תחילת ההתחייבות"
            value={`${formatInstant(sos.commitment_starts_at)} — פתיחת חלון השירות של הסניף`}
          />
        ) : null}
        <Row label="יעד הגעה" value={formatInstant(sos.arrival_target_at)} />
      </Card>

      {sos.description === null || sos.description === '' ? null : (
        <>
          <SectionTitle>מה נמסר</SectionTitle>
          <Card>
            <Text style={styles.body}>{sos.description}</Text>
          </Card>
        </>
      )}

      <SectionTitle>מצב הקריאה</SectionTitle>
      <Card>
        {steps.map((step) => (
          <Row
            key={step.key}
            label={step.label}
            value={step.at === null ? 'טרם' : formatInstant(step.at)}
          />
        ))}
      </Card>

      {missedArrivalTarget(sos) ? (
        <Note>
          ההגעה חרגה מיעד {String(SOS_ARRIVAL_SLA_HOURS)} השעות. החריגה נרשמה ודווחה להנהלה.
        </Note>
      ) : null}

      <Note>עדכון מצב הקריאה נעשה על ידי הטכנאי שמטפל בה. לשינוי או לביטול פנו למשרד.</Note>

      <Button label="חזרה לרשימה" tone="secondary" onPress={() => router.push('/portal/sos')} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base },
  padded: { flex: 1, padding: 16 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  body: { fontSize: T.body, textAlign: 'right', lineHeight: 22 },
});
