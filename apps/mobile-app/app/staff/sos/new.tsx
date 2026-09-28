import { useCallback, useMemo, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet } from 'react-native';

import { createSos, listEmployees } from '@argaman/api-client';
import type { EmployeeSummary } from '@argaman/api-client';
import { Field, newClientChangeId, useAsync, useSession } from '@argaman/mobile-core';
import { SOS_TEST_CALL_LABEL } from '@argaman/shared-types';

import { SosCommitmentNotice, SosReasonPicker, useSosCommitment } from '@/components/catalog-work';
import { SosFeeNoticeCard } from '@/components/sos-fee-notice';
import { FormCard, OwnerOnly, Picker } from '@/components/staff-ui';
import { siteLabel, useAction, useSites } from '@/lib/staff';

import { palette } from '@argaman/design-tokens';
/**
 * Opening an emergency on a customer's behalf.
 *
 * Left empty, the technician is the site's regular one, derived from who has
 * been there before. At a site nobody has visited there is no regular
 * technician to infer: the call opens as usual, the clock starts, and it waits
 * for manual assignment on the board.
 */
export default function NewSosScreen() {
  return (
    <OwnerOnly>
      <NewSosForm />
    </OwnerOnly>
  );
}

function NewSosForm() {
  const { api } = useSession();
  const router = useRouter();
  // From a ticket form that chose "היום — קריאת חירום" (round 2a item 2).
  const params = useLocalSearchParams<{ site_id?: string; description?: string }>();
  const sites = useSites(api);
  const techniciansLoad = useCallback(
    () => listEmployees(api, { role: 'technician' }).catch(() => [] as EmployeeSummary[]),
    [api],
  );
  const technicians = useAsync(techniciansLoad, [api]);
  const action = useAction();
  const changeId = useMemo(() => newClientChangeId(), []);

  const [siteId, setSiteId] = useState<string | null>(params.site_id ?? null);
  const [description, setDescription] = useState(params.description ?? '');
  const [technicianId, setTechnicianId] = useState<string | null>(null);
  const [reasonId, setReasonId] = useState<string | null>(null);
  // A drill (release gates item 25): every notification goes to the sink.
  const [kind, setKind] = useState<string | null>(null);
  // What the customer is promised, computed now for the chosen site — shown
  // before the call is sent (DECISIONS.md §38).
  const preview = useSosCommitment(siteId);

  const submit = () => {
    if (siteId === null) return;
    action.run(async () => {
      const call = await createSos(
        api,
        {
          site_id: siteId,
          description: description.trim(),
          assigned_employee_id: technicianId,
          sos_trigger_reason_id: reasonId,
          ...(kind === 'test' ? { test_mode: true } : {}),
          client_change_id: changeId,
        },
        { idempotencyKey: changeId },
      );
      router.replace(`/staff/sos/${call.id}`);
    }, 'קריאת החירום נפתחה ונשלחה לצוות.');
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <FormCard
        title="קריאת חירום חדשה"
        description="השאירו את הטכנאי ריק כדי לנתב את הקריאה לטכנאי הקבוע של הסניף. בסניף שטרם היה בו ביקור הקריאה תיפתח ללא טכנאי, השעון יתחיל לרוץ, והיא תמתין לשיוך ידני."
        action={action}
        submitLabel="פתיחת קריאת חירום"
        onSubmit={submit}
        tone="danger"
        disabled={siteId === null || description.trim() === ''}
      >
        <Picker
          label="סניף"
          options={(sites.data ?? []).map((site) => ({ value: site.id, label: siteLabel(site) }))}
          value={siteId}
          onChange={setSiteId}
          disabled={action.busy}
        />
        {siteId === null ? null : <SosCommitmentNotice preview={preview} />}
        <SosFeeNoticeCard siteId={siteId} />
        <SosReasonPicker preview={preview} value={reasonId} onChange={setReasonId} />
        <Field
          label="תיאור התקלה"
          value={description}
          onChangeText={setDescription}
          multiline
          editable={!action.busy}
        />
        <Picker
          label="טכנאי"
          emptyLabel="הטכנאי הקבוע של הסניף"
          options={(technicians.data ?? []).map((technician) => ({
            value: technician.id,
            label: technician.full_name,
          }))}
          value={technicianId}
          onChange={setTechnicianId}
          disabled={action.busy}
        />
        <Picker
          label="סוג הקריאה"
          emptyLabel="קריאה אמיתית"
          options={[
            {
              value: 'test',
              label: `${SOS_TEST_CALL_LABEL} — ההתראות נרשמות ביעד הבדיקה ולא נשלחות לאף אדם`,
            },
          ]}
          value={kind}
          onChange={setKind}
          disabled={action.busy}
        />
      </FormCard>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
});
