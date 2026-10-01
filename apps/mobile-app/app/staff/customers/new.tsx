import { useCallback, useMemo, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import {
  convertLead,
  createSite,
  createSiteContractTerms,
  getLead,
  listChecklistTemplates,
  listCustomers,
  listEmployees,
  listMaintenanceLabels,
  listPlanTemplates,
} from '@argaman/api-client';
import type { EmployeeSummary, LeadDetail, PlanTemplate } from '@argaman/api-client';
import { businessDate } from '@argaman/business-rules';
import {
  DEFAULT_VISIT_START,
  SETUP_STEPS,
  VISIT_DAYS,
  initialPlanFromTemplate,
  maintenanceRowsBody,
  techniciansForArea,
} from '@argaman/client-core';
import type { MaintenanceRowDraft } from '@argaman/client-core';
import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';
import {
  Badge,
  Button,
  Card,
  Chip,
  ClosedSelect,
  DateField,
  ErrorPanel,
  Field,
  Note,
  NumberField,
  Row,
  TimeField,
  formatInstant,
  formatMoney,
  newClientChangeId,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import type { ClosedSelectGroup } from '@argaman/mobile-core';

import { MaintenanceRowForm } from '@/components/maintenance-row-form';
import { ServiceAreaPicker } from '@/components/service-area-picker';
import { Heading, Loaded, OwnerOnly } from '@/components/staff-ui';
import { PAGE_LIMIT, optional, orDash, useAction } from '@/lib/staff';
import { MAINTENANCE_FREQUENCY_LABELS, hebrewCount } from '@argaman/shared-types';

const T = fieldProfile.text;

/**
 * Setting a customer up on the owner's phone — the web's `/customers/new`
 * (owner instruction, round 2a item 9, 2026-09-29; the owner's phone mirrors
 * the web, DECISIONS.md §18, and the office sets customers up on the web).
 *
 * Three steps on one screen with the progress on top: the customer and the
 * branch (the service area required, the branch's contact); the plan —
 * required, from the price list, with the day and hour its visits fall on and
 * the contract's agreed SOS rate and night coverage; and the regular
 * technician, those of the branch's area first. "סיום" is one `POST /sites`:
 * the customer, the site, the plan, its visits and the regular technician
 * together. The full weekly service window of a contract is edited on the
 * site's card afterwards.
 *
 * Round 2b (DECISIONS.md §5 and §26, amended 2026-09-29): converting a lead
 * ("המרה ללקוח") comes through this same wizard. The lead card opens it with
 * the lead's values as entry params plus `lead_id`; with a `lead_id`, "סיום"
 * calls `POST /leads/:id/convert` — the same set-up, in one transaction,
 * that also marks the lead converted. The old plan-less conversion screen is
 * gone.
 */
export default function NewCustomerScreen() {
  return (
    <OwnerOnly>
      <WizardEntry />
    </OwnerOnly>
  );
}

/** With a `lead_id`, the lead is loaded first: the guards need its state. */
function WizardEntry() {
  const params = useLocalSearchParams<{ lead_id?: string }>();
  const leadId = (params.lead_id ?? '').trim();
  if (leadId === '') return <SetupWizard lead={null} />;
  return <LeadConvertGate leadId={leadId} />;
}

function LeadConvertGate({ leadId }: { leadId: string }) {
  const { api } = useSession();
  const router = useRouter();
  const load = useCallback(() => getLead(api, leadId), [api, leadId]);
  const state = useAsync(load, [api, leadId]);

  return (
    <Loaded state={state} notFound="הליד לא נמצא.">
      {(lead) => {
        if (lead.converted_at !== null) {
          return (
            <ScrollView contentContainerStyle={styles.content}>
              <Text style={styles.heading}>המרה של הליד {lead.business_name}</Text>
              <Card>
                <Text style={styles.cardTitle}>הליד הזה כבר הומר ללקוח</Text>
                <Text style={styles.hint}>
                  {`ההמרה בוצעה ב־${formatInstant(lead.converted_at)}. לחיצה חוזרת לא תיצור לקוח או סניף נוספים.`}
                </Text>
              </Card>
              <Heading title="הרשומות שנוצרו" />
              <Button
                label="כרטיס הסניף"
                onPress={() => router.push(`/staff/customers/${lead.converted_site_id ?? ''}`)}
              />
              <Button
                label="חזרה לליד"
                tone="secondary"
                onPress={() => router.push(`/staff/crm/leads/${lead.id}`)}
              />
            </ScrollView>
          );
        }
        if (lead.stage !== 'won') {
          return (
            <ScrollView contentContainerStyle={styles.content}>
              <Text style={styles.heading}>המרה של הליד {lead.business_name}</Text>
              <Card>
                <Text style={styles.cardTitle}>הליד עדיין לא נסגר בהצלחה</Text>
                <Text style={styles.hint}>
                  המרה ללקוח אפשרית רק אחרי שהליד סומן כנסגר בהצלחה. סימון הזכייה עצמו אינו יוצר דבר
                  — הוא רק רושם שהעסקה סוכמה.
                </Text>
              </Card>
              <Button
                label="חזרה לליד"
                tone="secondary"
                onPress={() => router.push(`/staff/crm/leads/${lead.id}`)}
              />
            </ScrollView>
          );
        }
        return <SetupWizard lead={lead} />;
      }}
    </Loaded>
  );
}

type StepIndex = 0 | 1 | 2 | 3;

function templateLine(template: PlanTemplate): string {
  const parts = [
    `${String(template.visits_per_month)} ביקורים בחודש`,
    `${template.hours_per_visit.replace(/\.00$/, '')} שעות`,
    `${formatMoney(template.monthly_price)} לחודש`,
  ];
  if (template.sos_hourly_rate !== null) {
    parts.push(`חירום ${formatMoney(template.sos_hourly_rate)}`);
  }
  return parts.join(' · ');
}

function technicianLabel(employee: EmployeeSummary): string {
  const role = employee.role === 'senior_technician' ? 'בכיר' : 'טכנאי';
  return `${employee.full_name} (${role})`;
}

/**
 * The one closed select of step 3: the branch's own area first, the rest
 * beneath it, and "ללא" a real option (the empty string, sent as null).
 */
function technicianGroups(
  serviceArea: string,
  sameArea: readonly EmployeeSummary[],
  otherAreas: readonly EmployeeSummary[],
): ClosedSelectGroup[] {
  return [
    { label: '', options: [{ value: '', label: 'ללא טכנאי קבוע כרגע' }] },
    ...(sameArea.length > 0
      ? [
          {
            label: `באזור ${serviceArea}`,
            options: sameArea.map((employee) => ({
              value: employee.id,
              label: technicianLabel(employee),
            })),
          },
        ]
      : []),
    ...(otherAreas.length > 0
      ? [
          {
            label: sameArea.length > 0 ? 'אזורים אחרים' : 'טכנאים',
            options: otherAreas.map((employee) => ({
              value: employee.id,
              label: technicianLabel(employee),
              detail: orDash(employee.territory),
            })),
          },
        ]
      : []),
  ];
}

function SetupWizard({ lead }: { lead: LeadDetail | null }) {
  const { api } = useSession();
  const router = useRouter();
  // The wizard's entry params: the same names the web wizard reads from its
  // GET form, and what `leadWizardParams` builds when a lead card opens this
  // screen ("המרה ללקוח", round 2b).
  const params = useLocalSearchParams<{
    existing?: string;
    customer_id?: string;
    customer_name?: string;
    name?: string;
    address?: string;
    service_area?: string;
    contact_name?: string;
    contact_phone?: string;
  }>();
  const existing = params.existing === '1' || (params.customer_id ?? '') !== '';
  const action = useAction();
  const changeId = useMemo(() => newClientChangeId(), []);
  const today = useMemo(() => businessDate(new Date()), []);

  const [step, setStep] = useState<StepIndex>(0);
  // Step 1: the customer and the branch, prefilled from the entry params.
  const [customerId, setCustomerId] = useState<string | null>(params.customer_id ?? null);
  const [customerName, setCustomerName] = useState(params.customer_name ?? '');
  const [legalName, setLegalName] = useState('');
  const [name, setName] = useState(params.name ?? '');
  const [address, setAddress] = useState(params.address ?? '');
  const [serviceArea, setServiceArea] = useState(params.service_area ?? '');
  // The business owner - the person the deal was closed with (fix run
  // 2026-10-01, finding 1). A lead's contact prefills them; the branch's own
  // contact person moved OUT of set-up to the site card, optional.
  const [ownerName, setOwnerName] = useState(params.contact_name ?? '');
  const [ownerPhone, setOwnerPhone] = useState(params.contact_phone ?? '');
  // Step 2: the plan.
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [validFrom, setValidFrom] = useState<string>(today);
  const [visitDay, setVisitDay] = useState(0);
  const [visitTime, setVisitTime] = useState(DEFAULT_VISIT_START);
  const [agreedRate, setAgreedRate] = useState('');
  const [nightCoverage, setNightCoverage] = useState(false);
  // Step 3: the preventive-maintenance rows (round 2d part 2) — optional,
  // starting empty; "סיום" sends them inside the one set-up request.
  const [maintenanceRows, setMaintenanceRows] = useState<MaintenanceRowDraft[]>([]);
  // Step 4: the regular technician; null is "nobody for now".
  const [technicianId, setTechnicianId] = useState<string | null>(null);

  // A lead usually becomes a new customer, but the old conversion form also
  // opened a branch under an existing one, so a conversion offers the list too.
  const wantsCustomers = existing || lead !== null;
  const customersLoad = useCallback(
    () =>
      wantsCustomers
        ? listCustomers(api, { status: 'active', limit: PAGE_LIMIT }).then((page) => page.items)
        : Promise.resolve([]),
    [api, wantsCustomers],
  );
  const customers = useAsync(customersLoad, [api, wantsCustomers]);
  /** An existing customer takes the branch; otherwise a new one is described. */
  const useExistingCustomer = existing || (lead !== null && customerId !== null);
  const templatesLoad = useCallback(
    () => listPlanTemplates(api).then((items) => items.filter((item) => item.is_active)),
    [api],
  );
  const templates = useAsync(templatesLoad, [api]);
  const staffLoad = useCallback(() => listEmployees(api), [api]);
  const staff = useAsync(staffLoad, [api]);
  // The maintenance step's closed type list: the active checklist templates
  // and the free labels used before. A refusal costs the list, not the step.
  const checklistTemplatesLoad = useCallback(
    () => listChecklistTemplates(api).catch(() => []),
    [api],
  );
  const checklistTemplates = useAsync(checklistTemplatesLoad, [api]);
  const usedLabelsLoad = useCallback(() => listMaintenanceLabels(api).catch(() => []), [api]);
  const usedLabels = useAsync(usedLabelsLoad, [api]);

  const template = (templates.data ?? []).find((item) => item.id === templateId) ?? null;
  const { sameArea, otherAreas } = techniciansForArea(staff.data ?? [], optional(serviceArea));

  const stepOneReady =
    (useExistingCustomer ? customerId !== null : customerName.trim() !== '') &&
    (!useExistingCustomer || name.trim() !== '') &&
    address.trim() !== '' &&
    serviceArea.trim() !== '';
  const stepTwoReady = template !== null && /^\d{4}-\d{2}-\d{2}$/.test(validFrom);

  const finish = () => {
    if (template === null) return;
    action.run(async () => {
      const plan = initialPlanFromTemplate(template, {
        validFrom,
        dayOfWeek: visitDay,
        startTime: visitTime,
      });
      let siteId: string;
      if (lead === null) {
        const created = await createSite(
          api,
          {
            customer_id: useExistingCustomer ? customerId : null,
            customer_name: useExistingCustomer ? null : optional(customerName),
            legal_name: useExistingCustomer ? null : optional(legalName),
            owner_contact_name: useExistingCustomer ? null : optional(ownerName),
            owner_contact_phone: useExistingCustomer ? null : optional(ownerPhone),
            // Empty: the first branch takes the business's name (finding 1).
            name: optional(name),
            address: address.trim(),
            service_area: optional(serviceArea),
            default_technician_id: technicianId,
            plan,
            maintenance_rows:
              maintenanceRows.length > 0 ? maintenanceRowsBody(maintenanceRows) : null,
          },
          { idempotencyKey: changeId },
        );
        siteId = created.id;
      } else {
        // The same set-up through `POST /leads/:id/convert`: one transaction
        // that also marks the lead converted with a link to the site,
        // exactly once (DECISIONS.md §5 amended).
        const converted = await convertLead(
          api,
          lead.id,
          {
            customer_id: useExistingCustomer ? customerId : null,
            customer_name: useExistingCustomer ? null : optional(customerName),
            legal_name: useExistingCustomer ? null : optional(legalName),
            owner_contact_name: useExistingCustomer ? null : optional(ownerName),
            owner_contact_phone: useExistingCustomer ? null : optional(ownerPhone),
            site_name: optional(name),
            site_address: address.trim(),
            service_area: optional(serviceArea),
            default_technician_id: technicianId,
            plan,
            maintenance_rows:
              maintenanceRows.length > 0 ? maintenanceRowsBody(maintenanceRows) : null,
          },
          { idempotencyKey: changeId },
        );
        siteId = converted.site_id ?? '';
      }
      // The contract's terms are a version of their own, management's alone,
      // from the plan's first day. Only when something was agreed.
      if (agreedRate.trim() !== '' || nightCoverage) {
        await createSiteContractTerms(api, siteId, {
          service_schedule: null,
          night_coverage: nightCoverage,
          agreed_sos_rate: optional(agreedRate.replace(/,/g, '')),
          valid_from: validFrom,
          change_reason: 'הקמת לקוח',
          notes: null,
        });
      }
      router.replace(`/staff/customers/${siteId}`);
      return lead === null ? 'הלקוח הוקם.' : 'הלקוח הוקם והליד הומר.';
    });
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>{existing ? 'הוספת סניף' : 'לקוח חדש'}</Text>
      {lead === null ? null : (
        <Text style={styles.convertLine}>
          המרה של הליד {lead.business_name} — הסניף ייווצר עם מסלול, והליד יסומן כהומר.
        </Text>
      )}
      <View style={styles.steps}>
        {SETUP_STEPS.map((entry, index) => (
          <Badge
            key={entry.key}
            label={`${String(index + 1)}. ${entry.label}${index < step ? ' ✓' : ''}`}
            tone={index < step ? 'done' : index === step ? 'planned' : 'cancelled'}
          />
        ))}
      </View>

      {step === 0 ? (
        <Card>
          <Text style={styles.cardTitle}>1. לקוח וסניף</Text>
          {existing ? (
            <ClosedSelect
              label="לקוח"
              options={(customers.data ?? []).map((customer) => ({
                value: customer.id,
                label: customer.name,
              }))}
              value={customerId}
              onChange={setCustomerId}
            />
          ) : lead !== null ? (
            <ClosedSelect
              label="לקוח"
              options={[
                { value: '', label: 'יצירת לקוח חדש' },
                ...(customers.data ?? []).map((customer) => ({
                  value: customer.id,
                  label: `סניף נוסף אצל ${customer.name}`,
                })),
              ]}
              value={customerId ?? ''}
              onChange={(next) => setCustomerId(next === '' ? null : next)}
            />
          ) : null}
          {useExistingCustomer ? null : (
            <>
              <Field label="שם הלקוח" value={customerName} onChangeText={setCustomerName} />
              <Field label="שם משפטי (לא חובה)" value={legalName} onChangeText={setLegalName} />
              <Field label="בעל העסק — שם" value={ownerName} onChangeText={setOwnerName} />
              <Field label="טלפון בעל העסק" value={ownerPhone} onChangeText={setOwnerPhone} />
            </>
          )}
          {useExistingCustomer ? (
            <Field label="שם הסניף" value={name} onChangeText={setName} />
          ) : (
            <Note>הסניף הראשון נקרא על שם הלקוח. איש קשר בסניף מוזן בכרטיס הסניף, לא חובה.</Note>
          )}
          <Field label="כתובת" value={address} onChangeText={setAddress} />
          <ServiceAreaPicker
            label="אזור שירות (חובה)"
            value={serviceArea}
            onChange={setServiceArea}
          />
          <Button label="המשך — מסלול" onPress={() => setStep(1)} disabled={!stepOneReady} />
        </Card>
      ) : null}

      {step === 1 ? (
        <Card>
          <Text style={styles.cardTitle}>2. מסלול (חובה)</Text>
          {templates.error !== null ? (
            <ErrorPanel message={templates.error} onRetry={templates.reload} />
          ) : null}
          <View style={styles.options}>
            {(templates.data ?? []).map((item) => (
              <Card
                key={item.id}
                onPress={() => setTemplateId(item.id)}
                variant={item.id === templateId ? 'accent' : 'plain'}
              >
                <Text
                  style={styles.option}
                >{`${item.id === templateId ? '● ' : '○ '}${item.name}`}</Text>
                <Text style={styles.hint}>{templateLine(item)}</Text>
              </Card>
            ))}
          </View>
          {templates.data !== null && templates.data.length === 0 ? (
            <Note>אין מסלולים פעילים במחירון.</Note>
          ) : null}
          <DateField
            label="בתוקף מתאריך"
            value={validFrom}
            onChange={setValidFrom}
            minimumDate={today}
          />
          <ClosedSelect
            label="יום הביקור הקבוע"
            value={String(visitDay)}
            onChange={(next) => {
              const day = VISIT_DAYS.find((it) => String(it.value) === next);
              if (day !== undefined) setVisitDay(day.value);
            }}
            options={VISIT_DAYS.map((day) => ({ value: String(day.value), label: day.label }))}
          />
          <TimeField label="שעת הביקור" value={visitTime} onChange={setVisitTime} />
          <Note>
            הביקורים המתגלגלים נקבעים מהמסלול: מספר הביקורים בחודש לפי המסלול, ביום ובשעה שנבחרו.
          </Note>
          <Text style={styles.label}>תנאי חוזה (לא חובה)</Text>
          <NumberField
            label="תעריף קריאת חירום מוסכם (₪ לפני מע״מ)"
            kind="decimal"
            value={agreedRate}
            onChangeText={setAgreedRate}
            placeholder="ריק = תעריף המסלול"
          />
          <Chip
            label="כיסוי לילה: ימי השירות מכוסים כל שעות היממה"
            active={nightCoverage}
            role="button"
            onPress={() => setNightCoverage((on) => !on)}
          />
          <Note>חלון שירות שבועי מיוחד נקבע בכרטיס הסניף אחרי ההקמה.</Note>
          <Button label="המשך — תחזוקה מונעת" onPress={() => setStep(2)} disabled={!stepTwoReady} />
          <Button label="חזרה" tone="secondary" onPress={() => setStep(0)} />
        </Card>
      ) : null}

      {step === 2 ? (
        <Card>
          <Text style={styles.cardTitle}>3. תחזוקה מונעת (לא חובה)</Text>
          <Text style={styles.hint}>
            מה נבדק בכל ביקור, כל כמה זמן ובאיזו כמות — לפי מה שסוכם עם הלקוח. אפשר להשאיר ריק
            ולערוך בכרטיס הסניף.
          </Text>
          {maintenanceRows.map((row, index) => (
            <View key={`${row.label}-${String(index)}`} style={styles.rowLine}>
              <Text style={styles.rowText}>
                {`${row.label} · ${hebrewCount(row.quantity, 'פריט אחד', 'פריטים')} · ${MAINTENANCE_FREQUENCY_LABELS[row.frequencyMonths] ?? ''}${row.anchorDate === null ? '' : ` · מ-${row.anchorDate}`}`}
              </Text>
              <Button
                label="הסרה"
                tone="secondary"
                onPress={() => setMaintenanceRows((rows) => rows.filter((_, at) => at !== index))}
              />
            </View>
          ))}
          <MaintenanceRowForm
            templates={checklistTemplates.data ?? []}
            usedLabels={usedLabels.data ?? []}
            anchorHint="תחילת המסלול"
            onAdd={(draft) => setMaintenanceRows((rows) => [...rows, draft])}
          />
          <Button label="המשך — טכנאי קבוע" onPress={() => setStep(3)} />
          <Button label="חזרה" tone="secondary" onPress={() => setStep(1)} />
        </Card>
      ) : null}

      {step === 3 ? (
        <Card>
          <Text style={styles.cardTitle}>4. טכנאי קבוע</Text>
          <ClosedSelect
            label="טכנאי קבוע"
            groups={technicianGroups(serviceArea, sameArea, otherAreas)}
            value={technicianId ?? ''}
            onChange={(next) => setTechnicianId(next === '' ? null : next)}
          />
          <Note>
            הביקורים המתגלגלים של הסניף משובצים לטכנאי הקבוע אוטומטית. המשרד יכול לשנות ביקור בודד.
          </Note>
          <Row label="סניף" value={`${name.trim() === '' ? customerName : name} · ${address}`} />
          <Row label="מסלול" value={template?.name ?? '—'} />
          <Row
            label="תחזוקה מונעת"
            value={
              maintenanceRows.length === 0
                ? 'ללא שורות'
                : hebrewCount(maintenanceRows.length, 'שורה אחת', 'שורות')
            }
          />
          {action.error === null ? null : (
            <ErrorPanel message={action.error} reference={action.reference} />
          )}
          <Button
            label={
              action.busy ? 'שולח…' : lead === null ? 'סיום — הקמת הלקוח' : 'סיום ההקמה והמרת הליד'
            }
            onPress={finish}
            disabled={action.busy || !stepOneReady || !stepTwoReady}
          />
          <Button label="חזרה" tone="secondary" onPress={() => setStep(2)} disabled={action.busy} />
        </Card>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: {
    fontSize: T.screenTitle,
    fontFamily: nativeFonts.heading.extrabold,
    color: palette.ink,
    textAlign: 'right',
  },
  cardTitle: {
    fontSize: T.cardTitle,
    fontFamily: nativeFonts.heading.bold,
    color: palette.ink,
    textAlign: 'right',
  },
  convertLine: {
    fontSize: T.body,
    fontFamily: nativeFonts.heading.bold,
    color: palette.blueDeep,
    textAlign: 'right',
  },
  label: {
    fontSize: T.label,
    fontFamily: nativeFonts.heading.bold,
    color: palette.ink,
    textAlign: 'right',
  },
  options: { gap: 8 },
  steps: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8 },
  rowLine: { gap: 6 },
  rowText: {
    fontSize: T.body,
    fontFamily: nativeFonts.body.regular,
    color: palette.ink,
    textAlign: 'right',
  },
  option: {
    fontSize: T.body,
    fontFamily: nativeFonts.heading.bold,
    color: palette.ink,
    textAlign: 'right',
  },
  hint: {
    fontSize: T.help,
    fontFamily: nativeFonts.body.regular,
    color: palette.muted,
    textAlign: 'right',
  },
});
