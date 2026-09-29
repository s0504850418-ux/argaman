import { useCallback, useMemo, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { getOverage, listSites, submitCustomerOverageDecision } from '@argaman/api-client';
import { ApiClientError } from '@argaman/api-client';
import type { OverageDetail, OverageSummary } from '@argaman/api-client';
import { impliedHourlyRate } from '@argaman/business-rules';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  ErrorPanel,
  Field,
  Loading,
  Note,
  Row,
  SectionTitle,
  displayMessage,
  errorReference,
  formatInstant,
  formatMinutes,
  formatMoney,
  newClientChangeId,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { OVERAGE_STATUS_LABELS, asBranded, labelFor } from '@argaman/shared-types';
import type { MoneyString } from '@argaman/shared-types';

import { ACCOUNT_OWNER_ONLY, asCustomer, customerDecisionGate } from '@argaman/client-core';

import { nativeFonts, palette, portalProfile } from '@argaman/design-tokens';

const T = portalProfile.text;
/**
 * One request for extra time, and the decision only the account owner can make.
 *
 * Three things about it are load-bearing:
 *
 *   * The figure shown is the technician's estimate, unmodified. No rate is
 *     stored anywhere in the schema, so the hourly rate below is derived from
 *     this estimate — which is also how the server derives the rate it
 *     snapshots against the approval. The two cannot disagree.
 *   * The decision carries the version it was made against. If the office has
 *     already recorded an answer by telephone, or handed the request to the
 *     manual track, this one is refused rather than overwriting it, and the
 *     refusal arrives with the current record so the screen can say what
 *     happened instead of just failing.
 *   * A rejection is a decision and is recorded as one. It is not the same as
 *     not answering, which is what sends the request to the office.
 */
export default function ApprovalDetailScreen() {
  const { api, actor } = useSession();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string }>();
  const overageId = params.id;
  const customer = asCustomer(actor);

  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [reference, setReference] = useState<string | null>(null);
  const [conflict, setConflict] = useState<OverageSummary | null>(null);
  const [busy, setBusy] = useState(false);
  // The app's own window (round 2b item 5): which decision is being confirmed.
  const [confirming, setConfirming] = useState<'approved' | 'rejected' | null>(null);

  /*
   * One key per decision, held for the life of the screen.
   *
   * A retry after a lost response replays the stored answer rather than making
   * a second decision. Approving and rejecting get different keys because they
   * are different requests: the server rejects one key reused with a changed
   * body, and rightly.
   */
  const keys = useMemo(
    () => ({ approved: newClientChangeId(), rejected: newClientChangeId() }),
    [],
  );

  const mayDecide = customer?.role === 'primary_account_owner';

  const load = useCallback(async () => {
    // Only the account owner may read an overage at all: reading what is being
    // spent and agreeing to spend it are one authority, at the API and again
    // in the database.
    if (!mayDecide) return null;

    const [overage, sites] = await Promise.all([
      getOverage(api, overageId),
      listSites(api, { limit: 100 }),
    ]);
    const site = sites.items.find((candidate) => candidate.id === overage.site_id) ?? null;
    return { overage, siteName: site?.name ?? null };
  }, [api, overageId, mayDecide]);

  const state = useAsync(load, [api, overageId, mayDecide]);

  if (customer === null || !mayDecide) {
    return (
      <View style={styles.padded}>
        <Note>{ACCOUNT_OWNER_ONLY}</Note>
      </View>
    );
  }

  if (state.loading) return <Loading />;

  if (state.error !== null || state.data === null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel
          message={state.error ?? 'הבקשה לא נמצאה.'}
          reference={state.errorReference}
          onRetry={state.reload}
        />
      </View>
    );
  }

  const { overage, siteName }: { overage: OverageDetail; siteName: string | null } = state.data;
  // The conflicting record the server sent back, when it sent one: it is newer
  // than what this screen loaded, so it decides what may still be done.
  const effective = conflict ?? overage;
  const gate = customerDecisionGate({ status: effective.status, role: customer.role });

  const hourlyRate = impliedHourlyRate({
    estimatedExtraCost: asBranded<MoneyString>(overage.estimated_extra_cost),
    estimatedExtraMinutes: overage.estimated_extra_minutes,
  });

  const decide = (decision: 'approved' | 'rejected') => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setReference(null);

    submitCustomerOverageDecision(
      api,
      overage.id,
      {
        decision,
        note: note.trim() === '' ? null : note.trim(),
        expected_version: effective.version,
        client_change_id: keys[decision],
      },
      { idempotencyKey: keys[decision] },
    )
      .then(() => {
        setConflict(null);
        state.reload();
      })
      .catch((thrown: unknown) => {
        if (thrown instanceof ApiClientError && thrown.code === 'VERSION_CONFLICT') {
          // The record moved while this screen held it. The refusal carries the
          // server's copy, so the screen can show what it actually became.
          setConflict(thrown.current as OverageSummary);
        }
        setError(displayMessage(thrown));
        setReference(errorReference(thrown));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const confirm = (decision: 'approved' | 'rejected') => {
    setConfirming(decision);
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>{siteName ?? 'תוספת זמן'}</Text>
      <Badge label={labelFor(OVERAGE_STATUS_LABELS, effective.status)} />

      <Card>
        <Row label="תוספת זמן מוערכת" value={formatMinutes(overage.estimated_extra_minutes)} />
        <Row label="עלות מוערכת" value={formatMoney(overage.estimated_extra_cost)} />
        <Row label="לפי שעה" value={formatMoney(hourlyRate)} />
        <Row label="נפתחה" value={formatInstant(overage.created_at)} />
      </Card>

      <SectionTitle>הסיבה שנרשמה</SectionTitle>
      <Card>
        <Text style={styles.body}>{overage.reason}</Text>
      </Card>

      {overage.emergency_proceed ? (
        <Note>
          העבודה סומנה כדחופה והטכנאי המשיך בה כדי למנוע נזק. האישור כאן הוא על התשלום, ולא על ביצוע
          העבודה.
        </Note>
      ) : null}

      {overage.approvals.length === 0 ? null : (
        <>
          <SectionTitle>ההחלטה שנרשמה</SectionTitle>
          {overage.approvals.map((approval) => (
            <Card key={`${approval.decided_at}-${approval.decision}`}>
              <Row label="ההחלטה" value={approval.decision === 'approved' ? 'אושר' : 'נדחה'} />
              <Row
                label="נרשמה"
                value={
                  approval.approval_channel === 'customer_digital' ? 'באפליקציה' : 'על ידי המשרד'
                }
              />
              <Row label="לפי שעה" value={formatMoney(approval.rate_at_time_of_approval)} />
              <Row label="מועד" value={formatInstant(approval.decided_at)} />
              {approval.note === null || approval.note === '' ? null : (
                <Text style={styles.body}>{approval.note}</Text>
              )}
            </Card>
          ))}
        </>
      )}

      {error === null ? null : <ErrorPanel message={error} reference={reference} />}

      {gate.ok ? (
        <>
          <SectionTitle>ההחלטה שלכם</SectionTitle>
          <Field
            label="הערה (לא חובה)"
            value={note}
            onChangeText={setNote}
            multiline
            maxLength={2000}
            editable={!busy}
          />
          <Button
            label={busy ? 'שולח…' : 'אישור תוספת הזמן'}
            onPress={() => {
              confirm('approved');
            }}
            disabled={busy}
          />
          <Button
            label="דחיית הבקשה"
            tone="danger"
            onPress={() => {
              confirm('rejected');
            }}
            disabled={busy}
          />
        </>
      ) : (
        <Note>{gate.message}</Note>
      )}

      <Button
        label="חזרה לרשימה"
        tone="secondary"
        onPress={() => router.push('/portal/approvals')}
      />

      {/* The buttons name the act, never a bare "אישור" (round 2b item 5). */}
      <ConfirmDialog
        visible={confirming !== null}
        title={confirming === 'approved' ? 'אישור תוספת הזמן' : 'דחיית תוספת הזמן'}
        message={
          confirming === 'approved'
            ? `לאשר תוספת של ${formatMinutes(overage.estimated_extra_minutes)} בעלות ${formatMoney(overage.estimated_extra_cost)}?`
            : 'לדחות את הבקשה? העבודה הנוספת לא תבוצע.'
        }
        confirmLabel={confirming === 'approved' ? 'אישור התוספת בתשלום' : 'דחיית התוספת'}
        tone={confirming === 'approved' ? 'primary' : 'danger'}
        busy={busy}
        onConfirm={() => {
          const decision = confirming;
          setConfirming(null);
          if (decision !== null) decide(decision);
        }}
        onCancel={() => {
          setConfirming(null);
        }}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base },
  padded: { flex: 1, padding: 16 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  body: { fontSize: T.body, textAlign: 'right', lineHeight: 22 },
});
