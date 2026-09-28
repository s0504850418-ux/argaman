import { useCallback, useMemo, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import {
  createSite,
  createSiteContractTerms,
  listCustomers,
  listEmployees,
  listPlanTemplates,
} from '@argaman/api-client';
import type { EmployeeSummary, PlanTemplate } from '@argaman/api-client';
import { businessDate } from '@argaman/business-rules';
import {
  DEFAULT_VISIT_START,
  SETUP_STEPS,
  VISIT_DAYS,
  initialPlanFromTemplate,
  techniciansForArea,
} from '@argaman/client-core';
import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';
import {
  Badge,
  Button,
  Card,
  Chip,
  DateField,
  ErrorPanel,
  Field,
  Note,
  NumberField,
  Row,
  TimeField,
  formatMoney,
  newClientChangeId,
  useAsync,
  useSession,
} from '@argaman/mobile-core';

import { ServiceAreaPicker } from '@/components/service-area-picker';
import { FilterRow, OwnerOnly, Picker } from '@/components/staff-ui';
import { PAGE_LIMIT, optional, orDash, useAction } from '@/lib/staff';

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
 */
export default function NewCustomerScreen() {
  return (
    <OwnerOnly>
      <SetupWizard />
    </OwnerOnly>
  );
}

type StepIndex = 0 | 1 | 2;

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

function SetupWizard() {
  const { api } = useSession();
  const router = useRouter();
  const params = useLocalSearchParams<{ existing?: string; customer_id?: string }>();
  const existing = params.existing === '1' || (params.customer_id ?? '') !== '';
  const action = useAction();
  const changeId = useMemo(() => newClientChangeId(), []);
  const today = useMemo(() => businessDate(new Date()), []);

  const [step, setStep] = useState<StepIndex>(0);
  // Step 1: the customer and the branch.
  const [customerId, setCustomerId] = useState<string | null>(params.customer_id ?? null);
  const [customerName, setCustomerName] = useState('');
  const [legalName, setLegalName] = useState('');
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [serviceArea, setServiceArea] = useState('');
  const [contactName, setContactName] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  // Step 2: the plan.
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [validFrom, setValidFrom] = useState<string>(today);
  const [visitDay, setVisitDay] = useState(0);
  const [visitTime, setVisitTime] = useState(DEFAULT_VISIT_START);
  const [agreedRate, setAgreedRate] = useState('');
  const [nightCoverage, setNightCoverage] = useState(false);
  // Step 3: the regular technician; null is "nobody for now".
  const [technicianId, setTechnicianId] = useState<string | null>(null);

  const customersLoad = useCallback(
    () =>
      existing
        ? listCustomers(api, { status: 'active', limit: PAGE_LIMIT }).then((page) => page.items)
        : Promise.resolve([]),
    [api, existing],
  );
  const customers = useAsync(customersLoad, [api, existing]);
  const templatesLoad = useCallback(
    () => listPlanTemplates(api).then((items) => items.filter((item) => item.is_active)),
    [api],
  );
  const templates = useAsync(templatesLoad, [api]);
  const staffLoad = useCallback(() => listEmployees(api), [api]);
  const staff = useAsync(staffLoad, [api]);

  const template = (templates.data ?? []).find((item) => item.id === templateId) ?? null;
  const { sameArea, otherAreas } = techniciansForArea(staff.data ?? [], optional(serviceArea));

  const stepOneReady =
    (existing ? customerId !== null : customerName.trim() !== '') &&
    name.trim() !== '' &&
    address.trim() !== '' &&
    serviceArea.trim() !== '';
  const stepTwoReady = template !== null && /^\d{4}-\d{2}-\d{2}$/.test(validFrom);

  const finish = () => {
    if (template === null) return;
    action.run(async () => {
      const created = await createSite(
        api,
        {
          customer_id: existing ? customerId : null,
          customer_name: existing ? null : optional(customerName),
          legal_name: existing ? null : optional(legalName),
          name: name.trim(),
          address: address.trim(),
          service_area: optional(serviceArea),
          contact_name: optional(contactName),
          contact_phone: optional(contactPhone),
          default_technician_id: technicianId,
          plan: initialPlanFromTemplate(template, {
            validFrom,
            dayOfWeek: visitDay,
            startTime: visitTime,
          }),
        },
        { idempotencyKey: changeId },
      );
      // The contract's terms are a version of their own, management's alone,
      // from the plan's first day. Only when something was agreed.
      if (agreedRate.trim() !== '' || nightCoverage) {
        await createSiteContractTerms(api, created.id, {
          service_schedule: null,
          night_coverage: nightCoverage,
          agreed_sos_rate: optional(agreedRate.replace(/,/g, '')),
          valid_from: validFrom,
          change_reason: 'הקמת לקוח',
          notes: null,
        });
      }
      router.replace(`/staff/customers/${created.id}`);
      return 'הלקוח הוקם.';
    });
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>{existing ? 'הוספת סניף' : 'לקוח חדש'}</Text>
      <FilterRow>
        {SETUP_STEPS.map((entry, index) => (
          <Badge
            key={entry.key}
            label={`${String(index + 1)}. ${entry.label}${index < step ? ' ✓' : ''}`}
            tone={index < step ? 'done' : index === step ? 'planned' : 'cancelled'}
          />
        ))}
      </FilterRow>

      {step === 0 ? (
        <Card>
          <Text style={styles.cardTitle}>1. לקוח וסניף</Text>
          {existing ? (
            <Picker
              label="לקוח"
              options={(customers.data ?? []).map((customer) => ({
                value: customer.id,
                label: customer.name,
              }))}
              value={customerId}
              onChange={setCustomerId}
            />
          ) : (
            <>
              <Field label="שם הלקוח" value={customerName} onChangeText={setCustomerName} />
              <Field label="שם משפטי (לא חובה)" value={legalName} onChangeText={setLegalName} />
            </>
          )}
          <Field label="שם הסניף" value={name} onChangeText={setName} />
          <Field label="כתובת" value={address} onChangeText={setAddress} />
          <ServiceAreaPicker
            label="אזור שירות (חובה)"
            value={serviceArea}
            onChange={setServiceArea}
          />
          <Field label="איש קשר בסניף" value={contactName} onChangeText={setContactName} />
          <Field label="טלפון איש הקשר" value={contactPhone} onChangeText={setContactPhone} />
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
          <Text style={styles.label}>יום הביקור הקבוע</Text>
          <FilterRow>
            {VISIT_DAYS.map((day) => (
              <Chip
                key={day.value}
                label={day.label}
                active={visitDay === day.value}
                onPress={() => setVisitDay(day.value)}
              />
            ))}
          </FilterRow>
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
          <Button label="המשך — טכנאי קבוע" onPress={() => setStep(2)} disabled={!stepTwoReady} />
          <Button label="חזרה" tone="secondary" onPress={() => setStep(0)} />
        </Card>
      ) : null}

      {step === 2 ? (
        <Card>
          <Text style={styles.cardTitle}>3. טכנאי קבוע</Text>
          {sameArea.length > 0 ? (
            <Picker
              label={`באזור ${serviceArea}`}
              options={sameArea.map((employee) => ({
                value: employee.id,
                label: technicianLabel(employee),
              }))}
              value={technicianId}
              onChange={setTechnicianId}
            />
          ) : null}
          <Picker
            label={sameArea.length > 0 ? 'אזורים אחרים' : 'טכנאים'}
            options={otherAreas.map((employee) => ({
              value: employee.id,
              label: `${technicianLabel(employee)} — ${orDash(employee.territory)}`,
            }))}
            value={technicianId}
            onChange={setTechnicianId}
            emptyLabel="ללא טכנאי קבוע כרגע"
          />
          <Note>
            הביקורים המתגלגלים של הסניף משובצים לטכנאי הקבוע אוטומטית. המשרד יכול לשנות ביקור בודד.
          </Note>
          <Row label="סניף" value={`${name} · ${address}`} />
          <Row label="מסלול" value={template?.name ?? '—'} />
          {action.error === null ? null : (
            <ErrorPanel message={action.error} reference={action.reference} />
          )}
          <Button
            label={action.busy ? 'שולח…' : 'סיום — הקמת הלקוח'}
            onPress={finish}
            disabled={action.busy || !stepOneReady || !stepTwoReady}
          />
          <Button label="חזרה" tone="secondary" onPress={() => setStep(1)} disabled={action.busy} />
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
  label: {
    fontSize: T.label,
    fontFamily: nativeFonts.heading.bold,
    color: palette.ink,
    textAlign: 'right',
  },
  options: { gap: 8 },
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
