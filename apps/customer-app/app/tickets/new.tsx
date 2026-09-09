import { useCallback, useMemo, useState } from 'react';
import { useRouter } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { createTicket, listSites } from '@argaman/api-client';
import {
  Button,
  ErrorPanel,
  Loading,
  SectionTitle,
  displayMessage,
  errorReference,
  newClientChangeId,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { TICKET_PRIORITIES, TICKET_PRIORITY_LABELS } from '@argaman/shared-types';
import type { TicketPriority } from '@argaman/shared-types';
import { createTicketSchema } from '@argaman/shared-validation';

/**
 * Opening a ticket.
 *
 * The form validates with `createTicketSchema` — the same schema the server
 * validates with — so a field this form accepts is never rejected on submit,
 * and tightening the rule tightens both halves at once.
 *
 * The visit is not chosen here. A ticket attaches to the site's next scheduled
 * visit server-side, because asking a customer to pick one from a list is a
 * worse experience than letting the office move it later.
 */
export default function NewTicketScreen() {
  const { api, actor } = useSession();
  const router = useRouter();

  const sites = useAsync(
    useCallback(() => listSites(api, { limit: 100 }), [api]),
    [api],
  );

  const [siteId, setSiteId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<TicketPriority>('normal');
  const [error, setError] = useState<string | null>(null);
  const [reference, setReference] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /**
   * One change id for the life of this screen.
   *
   * Regenerating it per attempt would turn a retry after a timeout into a
   * second ticket; keeping it means the server recognises the retry as the
   * same request it may already have processed.
   */
  const clientChangeId = useMemo(() => newClientChangeId(), []);

  const availableSites = sites.data?.items ?? [];
  const chosenSite =
    siteId ?? (availableSites.length === 1 ? (availableSites[0]?.id ?? null) : null);

  const submit = () => {
    if (busy) return;
    setError(null);
    setReference(null);
    setFieldError(null);

    if (chosenSite === null) {
      setFieldError('יש לבחור אתר.');
      return;
    }

    const parsed = createTicketSchema.safeParse({
      site_id: chosenSite,
      title,
      description: description === '' ? undefined : description,
      priority,
    });

    if (!parsed.success) {
      setFieldError(parsed.error.issues[0]?.message ?? 'הטופס אינו תקין.');
      return;
    }

    setBusy(true);
    createTicket(api, {
      site_id: parsed.data.site_id,
      title: parsed.data.title,
      description: parsed.data.description,
      priority: parsed.data.priority,
      client_change_id: clientChangeId,
    })
      .then((ticket) => {
        // Replace rather than push: going "back" to a submitted form invites a
        // second submission of a ticket that already exists.
        router.replace(`/tickets/${ticket.id}`);
      })
      .catch((thrown: unknown) => {
        setError(displayMessage(thrown));
        setReference(errorReference(thrown));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  if (sites.loading) return <Loading label="טוען אתרים…" />;

  if (sites.error !== null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel message={sites.error} reference={sites.errorReference} onRetry={sites.reload} />
      </View>
    );
  }

  if (availableSites.length === 0) {
    return (
      <View style={styles.padded}>
        <ErrorPanel message="לא נמצאו אתרים המשויכים לחשבון שלכם. פנו למשרד." />
      </View>
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.content}>
      {error === null ? null : <ErrorPanel message={error} reference={reference} />}
      {fieldError === null ? null : <ErrorPanel message={fieldError} />}

      {availableSites.length > 1 ? (
        <>
          <SectionTitle>אתר</SectionTitle>
          {availableSites.map((site) => (
            <Choice
              key={site.id}
              label={`${site.name} — ${site.address}`}
              active={chosenSite === site.id}
              onPress={() => setSiteId(site.id)}
            />
          ))}
        </>
      ) : (
        <Text style={styles.muted}>
          {availableSites[0]?.name} — {availableSites[0]?.address}
        </Text>
      )}

      <SectionTitle>נושא הקריאה</SectionTitle>
      <TextInput
        style={styles.input}
        value={title}
        onChangeText={setTitle}
        placeholder="לדוגמה: תקלה במקרר"
        editable={!busy}
        maxLength={200}
      />

      <SectionTitle>פירוט</SectionTitle>
      <TextInput
        style={[styles.input, styles.multiline]}
        value={description}
        onChangeText={setDescription}
        multiline
        numberOfLines={4}
        editable={!busy}
        maxLength={4000}
      />

      <SectionTitle>דחיפות</SectionTitle>
      <View style={styles.priorities}>
        {TICKET_PRIORITIES.filter((value) => value !== 'sos').map((value) => (
          <Choice
            key={value}
            label={TICKET_PRIORITY_LABELS[value]}
            active={priority === value}
            onPress={() => setPriority(value)}
          />
        ))}
      </View>
      {/* SOS is not a priority a customer sets on a ticket: it is a separate
          request with its own arrival commitment, and is opened from its own
          flow rather than by picking a word from this list. */}

      <Button
        label={busy ? 'שולח…' : 'פתיחת הקריאה'}
        onPress={submit}
        disabled={busy || actor === null}
      />
    </ScrollView>
  );
}

function Choice({
  label,
  active,
  onPress,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={[styles.choice, active ? styles.choiceActive : null]}
    >
      <Text style={[styles.choiceText, active ? styles.choiceTextActive : null]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 8, backgroundColor: '#faf9fb' },
  padded: { flex: 1, padding: 16 },
  muted: { fontSize: 14, textAlign: 'right', opacity: 0.7 },
  input: {
    borderWidth: 1,
    borderColor: '#d8d3e0',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    textAlign: 'right',
    backgroundColor: '#ffffff',
  },
  multiline: { minHeight: 96, textAlignVertical: 'top' },
  priorities: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8 },
  choice: {
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#d8d3e0',
    backgroundColor: '#ffffff',
  },
  choiceActive: { borderColor: '#4c1d95', backgroundColor: '#ede9fe' },
  choiceText: { fontSize: 15, textAlign: 'right', color: '#3f3a4a' },
  choiceTextActive: { color: '#4c1d95', fontWeight: '600' },
});
