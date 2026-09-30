import { getSiteCharge } from '@argaman/api-client';
import type { ChargeCreditNote, ChargePayment } from '@argaman/api-client';
import { ACCOUNT_OWNER_ONLY, chargePeriod, isAccountOwner } from '@argaman/client-core';
import { paymentMethodLabel } from '@argaman/shared-types';

import {
  Card,
  DataTable,
  ErrorPanel,
  Field,
  FieldGrid,
  Note,
  PageHeader,
  Section,
  StatusBadge,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { formatDate, formatInstant, formatMoney, orDash } from '@/lib/format';
import { CHARGE_STATUS_LABELS, CHARGE_TYPE_LABELS } from '@/lib/labels';
import { currentCustomer } from '@/lib/portal';

export const dynamic = 'force-dynamic';

/**
 * One charge, broken down.
 *
 * The amount, the VAT and the total are three separate decimal strings from the
 * server and are shown as they arrived. Nothing is added up here: a total
 * recomputed on a page is a total that can disagree with the invoice.
 *
 * A payment appears once and in full — there are no partial payments in this
 * system, so a charge is either settled or it is not. A credit note is the
 * other direction: a compensation or waiver decided by management, which
 * reduces what the site owes without changing the charge that was issued.
 */
export default async function PortalChargePage({
  params,
}: {
  params: Promise<{ siteId: string; chargeId: string }>;
}) {
  const { siteId, chargeId } = await params;
  const customer = await currentCustomer();
  const back = `/portal/finance/${siteId}`;

  if (!isAccountOwner(customer)) {
    return (
      <>
        <PageHeader title="פרטי חיוב" backHref={back} backLabel="חזרה לחיובים" />
        <Note>{ACCOUNT_OWNER_ONLY}</Note>
      </>
    );
  }

  try {
    const charge = await getSiteCharge(serverApiClient(), siteId, chargeId);
    const period = chargePeriod(charge);

    const paymentColumns: readonly Column<ChargePayment>[] = [
      { header: 'סכום', cell: (payment) => formatMoney(payment.amount), numeric: true },
      { header: 'אמצעי', cell: (payment) => paymentMethodLabel(payment.method) },
      { header: 'מועד', cell: (payment) => formatInstant(payment.paid_at) },
      { header: 'הערה', cell: (payment) => orDash(payment.note) },
    ];

    const creditColumns: readonly Column<ChargeCreditNote>[] = [
      { header: 'סכום', cell: (credit) => formatMoney(credit.amount), numeric: true },
      { header: 'מועד', cell: (credit) => formatInstant(credit.issued_at) },
      { header: 'סיבה', cell: (credit) => credit.reason },
    ];

    return (
      <>
        <PageHeader
          title={CHARGE_TYPE_LABELS[charge.charge_type]}
          backHref={back}
          backLabel="חזרה לחיובים"
          actions={
            <StatusBadge status={charge.status} label={CHARGE_STATUS_LABELS[charge.status]} />
          }
        />

        <Card>
          <FieldGrid>
            {period !== null && <Field label="תקופה" value={period} />}
            <Field label="לפני מע״מ" value={formatMoney(charge.amount)} />
            <Field label="מע״מ" value={formatMoney(charge.vat_amount)} />
            <Field label="סך הכול" value={formatMoney(charge.total)} />
            <Field label="הונפק" value={formatInstant(charge.created_at)} />
            {/* The date alone — the customer is never tagged late here
                (owner ruling, round 2d part 3, item ד). */}
            {charge.due_date != null && (
              <Field label="מועד לתשלום" value={formatDate(charge.due_date)} />
            )}
          </FieldGrid>
          {charge.description !== null && charge.description !== '' && (
            <p className="mt-4 text-sm whitespace-pre-wrap">{charge.description}</p>
          )}
        </Card>

        <Section title="תשלום">
          <DataTable
            columns={paymentColumns}
            rows={charge.payments}
            rowKey={(payment) => payment.paid_at}
            empty="החיוב טרם שולם."
          />
        </Section>

        {charge.credit_notes.length > 0 && (
          <Section title="זיכויים">
            <DataTable
              columns={creditColumns}
              rows={charge.credit_notes}
              rowKey={(credit) => credit.issued_at}
              empty=""
            />
          </Section>
        )}

        <Section>
          <Note>רישום תשלום והנפקת זיכוי מתבצעים על ידי ההנהלה. לבירור פנו למשרד.</Note>
        </Section>
      </>
    );
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }
}
