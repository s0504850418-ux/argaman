import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import {
  getOverage,
  handOverageToManual,
  recordManualOverageApproval,
  reviewOverage,
} from '@argaman/api-client';
import type { OverageDetail } from '@argaman/api-client';
import { describeRaisedOverage, overageNextStep } from '@argaman/client-core';
import {
  Badge,
  Button,
  Card,
  Chip,
  Field,
  Note,
  Row,
  SectionTitle,
  formatInstant,
  formatMinutes,
  formatMoney,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { OVERAGE_STATUS_LABELS, labelFor } from '@argaman/shared-types';

import { FilterRow, FormCard, Heading, Loaded, OwnerOnly } from '@/components/staff-ui';
import { optional, orDash, useAction } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One overage, and the decisions recorded against it.
 *
 * Three actions live here and one deliberately does not: the customer's own
 * digital approval is refused to every employee by the API, so there is no
 * form for it. What the office does instead is record the answer that arrived
 * by telephone, with a note saying how — required by the API, because an
 * approval nobody can trace is not an approval. The rate on each decision is
 * a snapshot, shown and never recalculated.
 */
export default function StaffOverageScreen() {
  return (
    <OwnerOnly>
      <OverageDetailScreen />
    </OwnerOnly>
  );
}

function OverageDetailScreen() {
  const { api } = useSession();
  const { id, raised } = useLocalSearchParams<{ id: string; raised?: string }>();

  const load = useCallback(() => getOverage(api, id), [api, id]);
  const state = useAsync(load, [api, id]);

  return (
    <Loaded state={state} notFound="החריגה לא נמצאה.">
      {(overage) => (
        <OverageBody overage={overage} justRaised={raised === '1'} reload={state.reload} />
      )}
    </Loaded>
  );
}

function OverageBody({
  overage,
  justRaised,
  reload,
}: {
  overage: OverageDetail;
  justRaised: boolean;
  reload: () => void;
}) {
  const { api } = useSession();
  const router = useRouter();

  const decide = useAction();
  const handOver = useAction();
  const review = useAction();

  const [decision, setDecision] = useState<'approved' | 'rejected'>('approved');
  const [decisionNote, setDecisionNote] = useState('');
  const [handNote, setHandNote] = useState('');
  const [reviewNote, setReviewNote] = useState('');

  const waiting =
    overage.status === 'pending_customer_approval' || overage.status === 'pending_manual_approval';

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>בקשה לזמן נוסף</Text>
      <Badge label={labelFor(OVERAGE_STATUS_LABELS, overage.status)} />
      {justRaised ? <Note>{describeRaisedOverage(overage)}</Note> : null}

      <Card>
        <Row label="זמן נוסף" value={formatMinutes(overage.estimated_extra_minutes)} />
        <Row label="עלות מוערכת" value={formatMoney(overage.estimated_extra_cost)} />
        <Row label="הסיבה" value={overage.reason} />
        <Row label="בתוך הסבילות" value={overage.tolerance_applied ? 'כן' : 'לא'} />
        <Row label="המשך חירום" value={overage.emergency_proceed ? 'כן' : 'לא'} />
        <Row label="דווחה" value={formatInstant(overage.created_at)} />
        <Row label="סקירת הנהלה" value={formatInstant(overage.management_reviewed_at)} />
        <Row label="השלב הבא" value={overageNextStep(overage)} />
        <Text style={styles.hint}>
          הסכום הוא הערכת הטכנאי כפי שהוצגה ללקוח. המערכת אינה מחשבת אותו מחדש ואינה מחזיקה תעריף
          שעתי.
        </Text>
      </Card>

      <Button
        label="כרטיס הסניף"
        tone="secondary"
        onPress={() => router.push(`/staff/customers/${overage.site_id}`)}
      />
      {overage.ticket_id === null ? null : (
        <Button
          label="פתיחת הקריאה"
          tone="secondary"
          onPress={() => router.push(`/staff/tickets/${overage.ticket_id ?? ''}`)}
        />
      )}
      {overage.visit_id === null ? null : (
        <Button
          label="פתיחת הביקור"
          tone="secondary"
          onPress={() => router.push(`/staff/visits/${overage.visit_id ?? ''}`)}
        />
      )}
      {overage.sos_request_id === null ? null : (
        <Button
          label="פתיחת קריאת החירום"
          tone="secondary"
          onPress={() => router.push(`/staff/sos/${overage.sos_request_id ?? ''}`)}
        />
      )}

      <Heading
        title="ההחלטות שנרשמו"
        description="רישום בלתי הפיך של כל החלטה, עם התעריף שהיה בתוקף באותו רגע."
      />
      {overage.approvals.length === 0 ? (
        <Text style={styles.hint}>
          טרם נרשמה החלטה. העברה למסלול ידני וסקירת הנהלה אינן נרשמות כאן.
        </Text>
      ) : (
        overage.approvals.map((approval) => (
          <Card key={`${approval.decided_at}-${approval.approval_channel}`}>
            <Row
              label="ערוץ"
              value={
                approval.approval_channel === 'customer_digital'
                  ? 'אישור דיגיטלי של הלקוח'
                  : 'תיעוד ידני'
              }
            />
            <Row label="ההחלטה" value={approval.decision === 'approved' ? 'אושר' : 'נדחה'} />
            <Row label="תעריף בעת ההחלטה" value={formatMoney(approval.rate_at_time_of_approval)} />
            <Row label="תיעוד" value={orDash(approval.note)} />
            <Row label="מתי" value={formatInstant(approval.decided_at)} />
          </Card>
        ))
      )}

      <SectionTitle>פעולות</SectionTitle>

      <FormCard
        title="תיעוד תשובת הלקוח"
        description="לשימוש כאשר הלקוח ענה בטלפון או בוואטסאפ. התיעוד הוא שדה חובה: אישור שאי אפשר להתחקות אחריו אינו אישור."
        action={decide}
        submitLabel="רישום ההחלטה"
        onSubmit={() => {
          decide.run(async () => {
            await recordManualOverageApproval(api, overage.id, {
              decision,
              note: decisionNote.trim(),
              expected_version: overage.version,
            });
            reload();
          }, 'ההחלטה נרשמה.');
        }}
        disabled={decisionNote.trim() === ''}
      >
        <FilterRow>
          <Chip
            label="הלקוח אישר"
            active={decision === 'approved'}
            disabled={decide.busy}
            onPress={() => setDecision('approved')}
          />
          <Chip
            label="הלקוח דחה"
            active={decision === 'rejected'}
            disabled={decide.busy}
            onPress={() => setDecision('rejected')}
          />
        </FilterRow>
        <Field
          label="כיצד התקבלה התשובה"
          value={decisionNote}
          onChangeText={setDecisionNote}
          multiline
          editable={!decide.busy}
        />
      </FormCard>

      <FormCard
        title="העברה למסלול ידני"
        description="כאשר הלקוח אינו עונה לבקשה הדיגיטלית. זו אינה אישור: היא רק מעבירה את ההחלטה למשרד."
        action={handOver}
        submitLabel="העברה למסלול ידני"
        onSubmit={() => {
          handOver.run(async () => {
            await handOverageToManual(api, overage.id, { note: optional(handNote) });
            reload();
          }, 'החריגה הועברה למסלול ידני.');
        }}
      >
        <Field
          label="הערה"
          value={handNote}
          onChangeText={setHandNote}
          multiline
          editable={!handOver.busy}
        />
      </FormCard>

      <FormCard
        title="סקירת הנהלה"
        description="חריגה שאושרה אינה הופכת לחיוב עד שההנהלה סוקרת אותה. זהו השער האחרון לפני הכספים."
        action={review}
        submitLabel="סקירה ואישור להנפקת חיוב"
        onSubmit={() => {
          review.run(async () => {
            await reviewOverage(api, overage.id, {
              note: optional(reviewNote),
              expected_version: overage.version,
            });
            reload();
          }, 'הסקירה נרשמה.');
        }}
      >
        <Field
          label="הערת סקירה"
          value={reviewNote}
          onChangeText={setReviewNote}
          multiline
          editable={!review.busy}
        />
      </FormCard>

      {waiting ? (
        <Note>
          אישור דיגיטלי של הלקוח מתבצע באפליקציית הלקוח על ידי בעל החשבון בלבד. לצוות ארגמן אין דרך
          לאשר במקומו, ולכן אין כאן טופס לכך.
        </Note>
      ) : null}

      <Button
        label="חזרה לרשימה"
        tone="secondary"
        onPress={() => router.push('/staff/approvals')}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
