import { useCallback, useMemo, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { createSos, listSites } from '@argaman/api-client';
import {
  Button,
  Chip,
  ErrorPanel,
  Field,
  Loading,
  Note,
  SectionTitle,
  displayMessage,
  errorReference,
  newClientChangeId,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { createSosSchema } from '@argaman/shared-validation';

import { SosCommitmentNotice, SosReasonPicker, useSosCommitment } from '@/components/catalog-work';
import { SosFeeNoticeCard } from '@/components/sos-fee-notice';

import { palette, portalProfile } from '@argaman/design-tokens';

const T = portalProfile.text;
/**
 * Raising an emergency.
 *
 * Two fields, on purpose: which branch, and what has happened. Everything else
 * about an emergency is decided by the server and is not negotiable from here.
 * The customer does not name a technician — who is sent is Argaman's decision,
 * routed to the site's regular technician — and does not set the arrival time,
 * because a three-hour commitment measured from a moment the caller supplies is
 * not a commitment.
 *
 * What it costs is shown before sending (owner instruction, round 2a item 2,
 * 2026-09-29; DECISIONS.md §32 prices the call): the call-out fee of the
 * site's plan for the account owner, and to a site employee — who may not read
 * the plan — that a fee applies (`SosFeeNoticeCard`). A ticket form that chose
 * "היום — קריאת חירום" arrives here with the site and what was typed.
 *
 * A site with no visit history cannot be routed to anybody, and the server says
 * so rather than accepting a request that nobody would receive. That refusal is
 * shown as it arrives — it is a real gap in the specification, not a fault of
 * this screen.
 */
export default function NewSosScreen() {
  const { api } = useSession();
  const router = useRouter();
  const params = useLocalSearchParams<{ site_id?: string; description?: string }>();

  const sites = useAsync(
    useCallback(() => listSites(api, { limit: 100 }), [api]),
    [api],
  );

  const [siteId, setSiteId] = useState<string | null>(params.site_id ?? null);
  const [description, setDescription] = useState(params.description ?? '');
  const [error, setError] = useState<string | null>(null);
  const [reference, setReference] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // One key for the life of the screen: a retry after a timeout must not send
  // a second technician to the same failure.
  const clientChangeId = useMemo(() => newClientChangeId(), []);

  const available = sites.data?.items ?? [];
  const chosen = siteId ?? (available.length === 1 ? (available[0]?.id ?? null) : null);
  const [reasonId, setReasonId] = useState<string | null>(null);
  // The commitment for a call opened now at the chosen branch, shown before
  // sending (DECISIONS.md §38): the date and hour, from the server.
  const preview = useSosCommitment(chosen);

  const submit = () => {
    if (busy) return;
    setError(null);
    setReference(null);

    if (chosen === null) {
      setError('יש לבחור סניף.');
      return;
    }

    const parsed = createSosSchema.safeParse({
      site_id: chosen,
      description,
      sos_trigger_reason_id: reasonId,
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'הטופס אינו תקין.');
      return;
    }

    setBusy(true);
    createSos(api, {
      site_id: parsed.data.site_id,
      description: parsed.data.description,
      sos_trigger_reason_id: parsed.data.sos_trigger_reason_id ?? null,
      client_change_id: clientChangeId,
    })
      .then((sos) => {
        // Replace rather than push: returning to a submitted emergency form is
        // an invitation to raise the same emergency twice.
        router.replace(`/portal/sos/${sos.id}`);
      })
      .catch((thrown: unknown) => {
        setError(displayMessage(thrown));
        setReference(errorReference(thrown));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  if (sites.loading) return <Loading label="טוען סניפים…" />;

  if (sites.error !== null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel message={sites.error} reference={sites.errorReference} onRetry={sites.reload} />
      </View>
    );
  }

  if (available.length === 0) {
    return (
      <View style={styles.padded}>
        <ErrorPanel message="לא נמצאו סניפים המשויכים לחשבון שלכם. פנו למשרד." />
      </View>
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.content}>
      {error === null ? null : <ErrorPanel message={error} reference={reference} />}

      {available.length > 1 ? (
        <>
          <SectionTitle>באיזה סניף</SectionTitle>
          <View style={styles.choices}>
            {available.map((site) => (
              <Chip
                key={site.id}
                label={site.name}
                active={chosen === site.id}
                onPress={() => setSiteId(site.id)}
                disabled={busy}
              />
            ))}
          </View>
        </>
      ) : (
        <Text style={styles.muted}>
          {available[0]?.name} — {available[0]?.address}
        </Text>
      )}

      {chosen === null ? null : <SosCommitmentNotice preview={preview} />}
      <SosFeeNoticeCard siteId={chosen} />

      <SectionTitle>מה קרה</SectionTitle>
      <SosReasonPicker preview={preview} value={reasonId} onChange={setReasonId} />
      <Field
        label="תיאור התקלה"
        value={description}
        onChangeText={setDescription}
        multiline
        maxLength={2000}
        editable={!busy}
        placeholder="לדוגמה: המקרר הפסיק לקרר והסחורה בסכנה"
      />

      <Note>לאחר הפתיחה נשלחת התראה לטכנאי האחראי ולהנהלה, ומצב הקריאה יופיע במסך הקריאה.</Note>

      <Button
        label={busy ? 'שולח…' : 'פתיחת קריאת חירום'}
        tone="danger"
        onPress={submit}
        disabled={busy}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base },
  padded: { flex: 1, padding: 16 },
  muted: { fontSize: T.help, textAlign: 'right', opacity: 0.7 },
  choices: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8 },
});
