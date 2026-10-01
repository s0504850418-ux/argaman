import { useMemo, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { createTicket } from '@argaman/api-client';
import {
  Button,
  ClosedSelect,
  ErrorPanel,
  Field,
  Note,
  newClientChangeId,
  useSession,
} from '@argaman/mobile-core';
import { TICKET_PRIORITIES, TICKET_PRIORITY_LABELS } from '@argaman/shared-types';
import type { TicketPriority } from '@argaman/shared-types';
import { createTicketSchema } from '@argaman/shared-validation';
import {
  DEFAULT_TICKET_WHEN,
  TICKET_WHEN_EXPLANATION,
  TICKET_WHEN_OPTIONS,
  sosDescriptionFromTicket,
} from '@argaman/client-core';
import type { TicketWhen } from '@argaman/client-core';

import { CustomerSitePicker } from '@/components/customer-site-picker';
import { OwnerOnly } from '@/components/staff-ui';
import { optional, useAction, useSites } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * Opening a ticket on behalf of a customer who telephoned — reached from the
 * site card (round 2c principle 10) and by its route.
 *
 * The guided shape (principle 5): the branch first, and the rest of the form
 * appears once there is one. The same schema the server validates with, the
 * same endpoint the portal posts to, and one change id for the life of the
 * form, so a retry after a lost response is the same ticket rather than a
 * second one. "היום — קריאת חירום" opens no ticket; it goes on to the
 * emergency form with the site and what was typed.
 */
export default function NewTicketScreen() {
  return (
    <OwnerOnly>
      <NewTicketForm />
    </OwnerOnly>
  );
}

function NewTicketForm() {
  const { api } = useSession();
  const router = useRouter();
  const sites = useSites(api);
  const action = useAction();
  const changeId = useMemo(() => newClientChangeId(), []);

  // The site card links here with its own site preselected (principle 10).
  const params = useLocalSearchParams<{ site_id?: string }>();
  const [siteId, setSiteId] = useState<string | null>(
    typeof params.site_id === 'string' && params.site_id !== '' ? params.site_id : null,
  );
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<TicketPriority>('normal');
  const [when, setWhen] = useState<TicketWhen>(DEFAULT_TICKET_WHEN);
  const [invalid, setInvalid] = useState<string | null>(null);

  const submit = () => {
    setInvalid(null);
    const parsed = createTicketSchema.safeParse({
      site_id: siteId ?? '',
      title: title.trim(),
      description: optional(description) ?? undefined,
      priority,
    });
    if (!parsed.success) {
      setInvalid('בדקו את השדות: סניף, נושא ודחיפות הם חובה.');
      return;
    }
    if (when === 'emergency') {
      router.push({
        pathname: '/staff/sos/new',
        params: {
          site_id: parsed.data.site_id,
          description: sosDescriptionFromTicket(parsed.data.title, parsed.data.description ?? ''),
        },
      });
      return;
    }
    action.run(async () => {
      const ticket = await createTicket(
        api,
        {
          site_id: parsed.data.site_id,
          title: parsed.data.title,
          description: parsed.data.description,
          priority: parsed.data.priority,
          client_change_id: changeId,
        },
        { idempotencyKey: changeId },
      );
      router.replace(`/staff/tickets/${ticket.id}`);
    }, 'התקלה נפתחה.');
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>תקלה חדשה</Text>
      <Text style={styles.hint}>
        ללקוח שהתקשר. התקלה תשויך לביקור הקרוב בסניף, או תישאר פתוחה עד שהמשרד ישבץ אותה.
      </Text>

      <CustomerSitePicker
        sites={sites.data ?? []}
        customerId={customerId}
        siteId={siteId}
        onPick={(next) => {
          setCustomerId(next.customerId);
          setSiteId(next.siteId);
        }}
        disabled={action.busy}
      />

      {siteId === null ? null : (
        <>
          <Field label="נושא התקלה" value={title} onChangeText={setTitle} editable={!action.busy} />
          <Field
            label="תיאור (לא חובה)"
            value={description}
            onChangeText={setDescription}
            multiline
            editable={!action.busy}
          />
          <ClosedSelect
            label="דחיפות"
            options={TICKET_PRIORITIES.filter((value) => value !== 'sos').map((value) => ({
              value,
              label: TICKET_PRIORITY_LABELS[value],
            }))}
            value={priority}
            onChange={(next) => {
              const found = TICKET_PRIORITIES.find((value) => value === next);
              if (found !== undefined) setPriority(found);
            }}
            disabled={action.busy}
          />
          <ClosedSelect
            label="מתי"
            options={TICKET_WHEN_OPTIONS.map((option) => ({
              value: option.value,
              label: option.label,
            }))}
            value={when}
            onChange={(next) => setWhen(next === 'emergency' ? 'emergency' : 'next_visit')}
            disabled={action.busy}
          />
          <Note>{TICKET_WHEN_EXPLANATION}</Note>

          {invalid === null ? null : <Note>{invalid}</Note>}
          {action.error === null ? null : (
            <ErrorPanel message={action.error} reference={action.reference} />
          )}
          <Button
            label={
              action.busy ? 'שולח…' : when === 'emergency' ? 'המשך לקריאת חירום' : 'פתיחת תקלה'
            }
            tone={when === 'emergency' ? 'danger' : 'primary'}
            onPress={submit}
            disabled={action.busy || title.trim() === ''}
          />
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
