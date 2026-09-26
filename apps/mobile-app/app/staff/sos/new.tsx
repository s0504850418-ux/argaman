import { useCallback, useMemo, useState } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet } from 'react-native';

import { createSos, listEmployees } from '@argaman/api-client';
import type { EmployeeSummary } from '@argaman/api-client';
import { Field, newClientChangeId, useAsync, useSession } from '@argaman/mobile-core';

import { FormCard, OwnerOnly, Picker } from '@/components/staff-ui';
import { siteLabel, useAction, useSites } from '@/lib/staff';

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
  const sites = useSites(api);
  const techniciansLoad = useCallback(
    () => listEmployees(api, { role: 'technician' }).catch(() => [] as EmployeeSummary[]),
    [api],
  );
  const technicians = useAsync(techniciansLoad, [api]);
  const action = useAction();
  const changeId = useMemo(() => newClientChangeId(), []);

  const [siteId, setSiteId] = useState<string | null>(null);
  const [description, setDescription] = useState('');
  const [technicianId, setTechnicianId] = useState<string | null>(null);

  const submit = () => {
    if (siteId === null) return;
    action.run(async () => {
      const call = await createSos(
        api,
        {
          site_id: siteId,
          description: description.trim(),
          assigned_employee_id: technicianId,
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
      </FormCard>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: '#faf9fb', paddingBottom: 32 },
});
