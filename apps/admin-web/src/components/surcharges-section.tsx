import { getMaintenanceCatalog, listSurcharges } from '@argaman/api-client';
import type { CurrentActor, SurchargeApplication } from '@argaman/api-client';
import {
  SURCHARGE_CHANNEL_LABELS,
  SURCHARGE_STATUS_LABELS,
  employeePermissionScope,
  labelFor,
} from '@argaman/shared-types';

import {
  Badge,
  CancelLink,
  DataTable,
  FormCard,
  HiddenField,
  Note,
  Section,
  SelectField,
  SubmitButton,
  TextAreaField,
  TextField,
} from '@/components/ui';
import { NavRow, NavRows } from '@/components/entity-ui';
import type { Column } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import {
  cancelSurchargeAction,
  customerSurchargeDecisionAction,
  recordSurchargeDecisionAction,
  requestSurchargeAction,
} from '@/lib/catalog-work-actions';
import { formatInstant, formatMoney, orDash } from '@/lib/format';

/**
 * Surcharges on one piece of work (DECISIONS.md section 40).
 *
 * A catalog surcharge — "פתיחת סתימת צנרת", 400 before VAT — is its own
 * charge, VAT on top, and only after the customer's approval is recorded: who,
 * when and how. The office records a decision given by telephone or in
 * person; the account owner approves in the portal. Until then nothing is
 * charged, and the work it is for waits.
 */
export async function SurchargesSection({
  kind,
  sourceId,
  back,
  actor,
  isOwnWork,
  step,
}: {
  kind: 'ticket' | 'visit' | 'sos';
  sourceId: string;
  back: string;
  actor: CurrentActor | null;
  /** The technician is on this work (the matrix's own scope). */
  isOwnWork: boolean;
  /**
   * The staff pages' round-2c second step (the page's `step` query value, or
   * null when none is open). When given, each form waits behind a NavRow that
   * opens `?step=…`, one at a time; without it — the portal — the customer's
   * own approval forms render as before.
   */
  step?: string | null;
}) {
  const client = serverApiClient();
  const filter =
    kind === 'ticket'
      ? { ticket_id: sourceId }
      : kind === 'visit'
        ? { visit_id: sourceId }
        : { sos_request_id: sourceId };

  const role = actor?.actor_type === 'employee' ? actor.role : null;
  const customerOwner =
    actor?.actor_type === 'customer_user' && actor.role === 'primary_account_owner';
  const createScope =
    role === null ? 'none' : employeePermissionScope(role, 'time_overages', 'create');
  const mayRequest = createScope === 'all' || (createScope === 'own' && isOwnWork);
  const mayRecord =
    role !== null && employeePermissionScope(role, 'time_overages', 'approve_manual') === 'all';
  const readScope = role === null ? 'none' : employeePermissionScope(role, 'time_overages', 'read');
  if (!customerOwner && readScope === 'none') return null;

  const [page, catalog] = await Promise.all([
    listSurcharges(client, { ...filter, limit: 50 }).catch(() => ({
      items: [] as SurchargeApplication[],
    })),
    mayRequest ? getMaintenanceCatalog(client).catch(() => null) : Promise.resolve(null),
  ]);
  const items = page.items;
  const pending = items.filter((item) => item.status === 'pending_approval');
  const surcharges = (catalog?.surcharges ?? []).filter((line) => line.is_active);

  // Round 2c: the staff detail pages pass their `step` query value, and every
  // form here waits behind a row until its step is open.
  const stepped = step !== undefined;
  const openStep = step ?? null;
  const stepHref = (name: string) => `${back}?step=${name}`;

  const columns: readonly Column<SurchargeApplication>[] = [
    { header: 'תוספת', cell: (item) => item.name },
    { header: 'סכום לפני מע״מ', cell: (item) => formatMoney(item.amount) },
    {
      header: 'מצב',
      cell: (item) => (
        <Badge
          label={labelFor(SURCHARGE_STATUS_LABELS, item.status)}
          tone={
            item.status === 'approved'
              ? 'positive'
              : item.status === 'pending_approval'
                ? 'warning'
                : 'neutral'
          }
        />
      ),
    },
    {
      header: 'ההחלטה',
      cell: (item) =>
        item.decided_at === null
          ? '—'
          : `${orDash(item.decided_by_name)} · ${labelFor(SURCHARGE_CHANNEL_LABELS, item.approval_channel ?? '')} · ${formatInstant(item.decided_at)}`,
    },
    { header: 'חויבה', cell: (item) => (item.charge_id === null ? '—' : 'כן') },
  ];

  return (
    <Section
      title="עבודות בתשלום נוסף"
      description="תוספת מחויבת בנפרד, מע״מ מעליה, ורק אחרי שאישור הלקוח נרשם: מי אישר, מתי ובאיזה אמצעי. בלי אישור רשום — אין חיוב."
    >
      <DataTable
        columns={columns}
        rows={items}
        rowKey={(item) => item.id}
        empty="אין תוספות לעבודה הזו."
      />

      {stepped ? (
        <div className="mt-3 space-y-3">
          {/* The round-2c second step: rows that open one form at a time. */}
          {openStep === null && (
            <NavRows>
              {mayRequest && surcharges.length > 0 && (
                <NavRow
                  href={stepHref('surcharge-new')}
                  title="הצעת עבודה נוספת"
                  explanation="מהמחירון · הלקוח מאשר לפני · מע״מ בנפרד. בעל החשבון מקבל הודעה באפליקציה."
                />
              )}
              {mayRecord &&
                pending.map((item) => (
                  <NavRow
                    key={item.id}
                    href={stepHref(`surcharge-decide-${item.id}`)}
                    title={`רישום החלטת הלקוח · ${item.name}`}
                    explanation="לאישור שהתקבל בטלפון, בוואטסאפ, בדוא״ל או פנים אל פנים."
                  />
                ))}
              {mayRequest &&
                pending.map((item) => (
                  <NavRow
                    key={`cancel-${item.id}`}
                    href={stepHref(`surcharge-cancel-${item.id}`)}
                    title={`ביטול ההצעה · ${item.name}`}
                    explanation="ההצעה תבוטל ולא תישלח ללקוח. אישור בשלב הבא."
                    danger
                  />
                ))}
            </NavRows>
          )}

          {openStep === 'surcharge-new' && mayRequest && surcharges.length > 0 && (
            <>
              <FormCard
                title="הצעת עבודה נוספת"
                description="מהמחירון · הלקוח מאשר לפני · מע״מ בנפרד. בעל החשבון מקבל הודעה באפליקציה."
                action={requestSurchargeAction}
              >
                <HiddenField name="back" value={back} />
                <HiddenField name="source_kind" value={kind} />
                <HiddenField name="source_id" value={sourceId} />
                <HiddenField name="client_change_id" value={crypto.randomUUID()} />
                <SelectField
                  name="surcharge_id"
                  label="התוספת"
                  required
                  options={[
                    { value: '', label: 'בחרו תוספת' },
                    ...surcharges.map((line) => ({
                      value: line.id,
                      label: `${line.name} · ${formatMoney(line.amount)} לפני מע״מ`,
                    })),
                  ]}
                />
                <TextAreaField name="note" label="הערה" rows={2} />
                <SubmitButton label="שליחה לאישור הלקוח" />
              </FormCard>
              <CancelLink href={back} />
            </>
          )}

          {mayRecord &&
            pending
              .filter((item) => openStep === `surcharge-decide-${item.id}`)
              .map((item) => (
                <div key={item.id}>
                  <FormCard
                    title={`רישום החלטת הלקוח · ${item.name}`}
                    description="לאישור שהתקבל בטלפון, בוואטסאפ, בדוא״ל או פנים אל פנים. שם המאשר נשמר עם ההחלטה."
                    action={recordSurchargeDecisionAction}
                  >
                    <HiddenField name="back" value={back} />
                    <HiddenField name="surcharge_application_id" value={item.id} />
                    <SelectField
                      name="decision"
                      label="ההחלטה"
                      required
                      options={[
                        { value: 'approved', label: 'אושרה' },
                        { value: 'declined', label: 'נדחתה' },
                      ]}
                    />
                    <SelectField
                      name="channel"
                      label="באיזה אמצעי"
                      required
                      options={(['phone', 'whatsapp', 'email', 'in_person'] as const).map(
                        (channel) => ({
                          value: channel,
                          label: SURCHARGE_CHANNEL_LABELS[channel] ?? channel,
                        }),
                      )}
                    />
                    <TextField name="approver_name" label="מי החליט (שם)" required />
                    <TextAreaField name="reason" label="הערה" rows={2} />
                    <SubmitButton label="רישום ההחלטה" />
                  </FormCard>
                  <CancelLink href={back} />
                </div>
              ))}

          {mayRequest &&
            pending
              .filter((item) => openStep === `surcharge-cancel-${item.id}`)
              .map((item) => (
                <div key={`cancel-${item.id}`}>
                  <FormCard title={`ביטול ההצעה · ${item.name}`} action={cancelSurchargeAction}>
                    <HiddenField name="back" value={back} />
                    <HiddenField name="surcharge_application_id" value={item.id} />
                    <SubmitButton label="ביטול" tone="danger" />
                  </FormCard>
                  <CancelLink href={back} />
                </div>
              ))}
        </div>
      ) : (
        <div className="mt-3 grid gap-3 lg:grid-cols-2">
          {mayRequest && surcharges.length > 0 && (
            <FormCard
              title="הצעת עבודה נוספת"
              description="מהמחירון · הלקוח מאשר לפני · מע״מ בנפרד. בעל החשבון מקבל הודעה באפליקציה."
              action={requestSurchargeAction}
            >
              <HiddenField name="back" value={back} />
              <HiddenField name="source_kind" value={kind} />
              <HiddenField name="source_id" value={sourceId} />
              <HiddenField name="client_change_id" value={crypto.randomUUID()} />
              <SelectField
                name="surcharge_id"
                label="התוספת"
                required
                options={[
                  { value: '', label: 'בחרו תוספת' },
                  ...surcharges.map((line) => ({
                    value: line.id,
                    label: `${line.name} · ${formatMoney(line.amount)} לפני מע״מ`,
                  })),
                ]}
              />
              <TextAreaField name="note" label="הערה" rows={2} />
              <SubmitButton label="שליחה לאישור הלקוח" />
            </FormCard>
          )}

          {mayRecord &&
            pending.map((item) => (
              <FormCard
                key={item.id}
                title={`רישום החלטת הלקוח · ${item.name}`}
                description="לאישור שהתקבל בטלפון, בוואטסאפ, בדוא״ל או פנים אל פנים. שם המאשר נשמר עם ההחלטה."
                action={recordSurchargeDecisionAction}
              >
                <HiddenField name="back" value={back} />
                <HiddenField name="surcharge_application_id" value={item.id} />
                <SelectField
                  name="decision"
                  label="ההחלטה"
                  required
                  options={[
                    { value: 'approved', label: 'אושרה' },
                    { value: 'declined', label: 'נדחתה' },
                  ]}
                />
                <SelectField
                  name="channel"
                  label="באיזה אמצעי"
                  required
                  options={(['phone', 'whatsapp', 'email', 'in_person'] as const).map(
                    (channel) => ({
                      value: channel,
                      label: SURCHARGE_CHANNEL_LABELS[channel] ?? channel,
                    }),
                  )}
                />
                <TextField name="approver_name" label="מי החליט (שם)" required />
                <TextAreaField name="reason" label="הערה" rows={2} />
                <SubmitButton label="רישום ההחלטה" />
              </FormCard>
            ))}

          {customerOwner &&
            pending.map((item) => (
              <FormCard
                key={item.id}
                title={`${item.name} · ${formatMoney(item.amount)} לפני מע״מ`}
                description="התוספת תחויב בנפרד, מע״מ מעליה, רק אם תאשרו. העבודה תתבצע לאחר האישור."
                action={customerSurchargeDecisionAction}
              >
                <HiddenField name="back" value={back} />
                <HiddenField name="surcharge_application_id" value={item.id} />
                <SelectField
                  name="decision"
                  label="ההחלטה שלכם"
                  required
                  options={[
                    { value: 'approved', label: 'מאשר/ת' },
                    { value: 'declined', label: 'לא מאשר/ת' },
                  ]}
                />
                <TextAreaField name="reason" label="הערה (לא חובה)" rows={2} />
                <SubmitButton label="שליחת ההחלטה" />
              </FormCard>
            ))}

          {mayRequest &&
            pending.map((item) => (
              <FormCard
                key={`cancel-${item.id}`}
                title={`ביטול ההצעה · ${item.name}`}
                action={cancelSurchargeAction}
              >
                <HiddenField name="back" value={back} />
                <HiddenField name="surcharge_application_id" value={item.id} />
                <SubmitButton label="ביטול" tone="danger" />
              </FormCard>
            ))}
        </div>
      )}
      {mayRequest && surcharges.length === 0 && <Note>אין תוספות פעילות במחירון האחזקה.</Note>}
    </Section>
  );
}
