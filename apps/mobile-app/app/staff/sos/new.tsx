import { useCallback, useMemo, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { createSos, listEmployees } from '@argaman/api-client';
import type { EmployeeSummary } from '@argaman/api-client';
import {
  Button,
  ClosedSelect,
  ErrorPanel,
  Field,
  newClientChangeId,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { SOS_TEST_CALL_LABEL } from '@argaman/shared-types';

import { SosCommitmentNotice, SosReasonPicker, useSosCommitment } from '@/components/catalog-work';
import { CustomerSitePicker } from '@/components/customer-site-picker';
import { SosFeeNoticeCard } from '@/components/sos-fee-notice';
import { OwnerOnly } from '@/components/staff-ui';
import { useAction, useSites } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * Opening an emergency on a customer's behalf, in the guided shape (round 2c
 * principle 5): the branch first, and only then the commitment, the fee, the
 * fault and who goes.
 *
 * Left empty, the technician is the site's regular one, derived from who has
 * been there before. At a site nobody has visited there is no regular
 * technician to infer: the call opens as usual, the clock starts, and it
 * waits for manual assignment on the board.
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
  const [customerId, setCustomerId] = useState<string | null>(null);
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
      <Text style={styles.heading}>קריאת חירום חדשה</Text>
      <Text style={styles.hint}>
        טכנאי שלא נבחר הוא הטכנאי הקבוע של הסניף; בסניף שטרם היה בו ביקור הקריאה תיפתח ללא טכנאי
        ותמתין לשיוך ידני.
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
          <SosCommitmentNotice preview={preview} />
          <SosFeeNoticeCard siteId={siteId} />
          <SosReasonPicker preview={preview} value={reasonId} onChange={setReasonId} />
          <Field
            label="תיאור התקלה"
            value={description}
            onChangeText={setDescription}
            multiline
            editable={!action.busy}
          />
          <ClosedSelect
            label="טכנאי"
            options={[
              { value: '', label: 'הטכנאי הקבוע של הסניף' },
              ...(technicians.data ?? []).map((technician) => ({
                value: technician.id,
                label: technician.full_name,
              })),
            ]}
            value={technicianId ?? ''}
            onChange={(next) => setTechnicianId(next === '' ? null : next)}
            placeholder="הטכנאי הקבוע של הסניף"
            disabled={action.busy}
          />
          <ClosedSelect
            label="סוג הקריאה"
            options={[
              { value: '', label: 'קריאה אמיתית' },
              {
                value: 'test',
                label: SOS_TEST_CALL_LABEL,
                detail: 'ההתראות נרשמות ביעד הבדיקה ולא נשלחות לאף אדם',
              },
            ]}
            value={kind ?? ''}
            onChange={(next) => setKind(next === '' ? null : next)}
            placeholder="קריאה אמיתית"
            disabled={action.busy}
          />

          {action.error === null ? null : (
            <ErrorPanel message={action.error} reference={action.reference} />
          )}
          <Button
            label={action.busy ? 'שולח…' : 'פתיחת קריאת חירום'}
            tone="danger"
            onPress={submit}
            disabled={action.busy || description.trim() === ''}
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
