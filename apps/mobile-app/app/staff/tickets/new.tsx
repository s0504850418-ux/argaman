import { useMemo, useState } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet } from 'react-native';

import { createTicket } from '@argaman/api-client';
import { Chip, Field, Note, newClientChangeId, useSession } from '@argaman/mobile-core';
import { TICKET_PRIORITIES, TICKET_PRIORITY_LABELS } from '@argaman/shared-types';
import type { TicketPriority } from '@argaman/shared-types';
import { createTicketSchema } from '@argaman/shared-validation';
import { DEFAULT_TICKET_WHEN, sosDescriptionFromTicket } from '@argaman/client-core';
import type { TicketWhen } from '@argaman/client-core';

import { FilterRow, FormCard, OwnerOnly, Picker } from '@/components/staff-ui';
import { TicketWhenPicker } from '@/components/ticket-when';
import { optional, siteLabel, useAction, useSites } from '@/lib/staff';

import { palette } from '@argaman/design-tokens';
/**
 * Opening a ticket on behalf of a customer who telephoned.
 *
 * The same schema the server validates with, the same endpoint the portal
 * posts to, and one change id for the life of the form, so a retry after a
 * lost response is the same ticket rather than a second one. The visit is not
 * chosen: the server attaches the ticket to the site's next scheduled visit,
 * or leaves it open for the office to place.
 *
 * "מתי" (round 2a item 2): "היום — קריאת חירום" opens no ticket; it goes on to
 * the emergency form with the site and what was typed.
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

  const [siteId, setSiteId] = useState<string | null>(null);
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
    }, 'הקריאה נפתחה.');
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <FormCard
        title="קריאה חדשה"
        description="ללקוח שהתקשר. הקריאה תשויך לביקור הקרוב בסניף, או תישאר פתוחה עד שהמשרד ישבץ אותה."
        action={action}
        submitLabel={when === 'emergency' ? 'המשך לקריאת חירום' : 'פתיחת קריאה'}
        tone={when === 'emergency' ? 'danger' : 'primary'}
        onSubmit={submit}
        disabled={siteId === null || title.trim() === ''}
      >
        <Picker
          label="סניף"
          options={(sites.data ?? []).map((site) => ({ value: site.id, label: siteLabel(site) }))}
          value={siteId}
          onChange={setSiteId}
          disabled={action.busy}
        />
        <Field label="נושא הקריאה" value={title} onChangeText={setTitle} editable={!action.busy} />
        <Field
          label="תיאור (לא חובה)"
          value={description}
          onChangeText={setDescription}
          multiline
          editable={!action.busy}
        />
        <FilterRow>
          {TICKET_PRIORITIES.filter((value) => value !== 'sos').map((value) => (
            <Chip
              key={value}
              label={TICKET_PRIORITY_LABELS[value]}
              active={priority === value}
              disabled={action.busy}
              onPress={() => setPriority(value)}
            />
          ))}
        </FilterRow>
        <TicketWhenPicker value={when} onChange={setWhen} disabled={action.busy} />
        {invalid === null ? null : <Note>{invalid}</Note>}
      </FormCard>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
});
