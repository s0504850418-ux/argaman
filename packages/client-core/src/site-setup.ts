import type { InitialPlanBody } from '@argaman/api-client';
import { serviceAreaKey } from '@argaman/shared-validation';

/**
 * Setting a customer up (owner instruction, round 2a item 9, 2026-09-29): the
 * same steps on the web and on the owner's phone — customer and site, the
 * plan, the preventive-maintenance plan (round 2d part 2, decision 4: an
 * optional step that starts empty), then the regular technician — so the
 * rules below are the two surfaces' one copy.
 */

export const SETUP_STEPS = [
  { key: 'site', label: 'לקוח וסניף' },
  { key: 'plan', label: 'מסלול' },
  { key: 'maintenance', label: 'תחזוקה מונעת' },
  { key: 'technician', label: 'טכנאי קבוע' },
] as const;

/**
 * One drafted preventive-maintenance row, as both wizards hold it before
 * "סיום" sends the list inside the one set-up request.
 */
export interface MaintenanceRowDraft {
  /** A checklist template's id, or null for a free "other" row. */
  templateId: string | null;
  /** The shown label: the template's name, or the free text. */
  label: string;
  quantity: number;
  frequencyMonths: number;
  /** Empty means "the plan's start" — the server anchors it. */
  anchorDate: string | null;
}

/** The drafts as `maintenance_rows` of `POST /sites` / the conversion. */
export function maintenanceRowsBody(
  drafts: readonly MaintenanceRowDraft[],
): {
  template_id: string | null;
  equipment_label: string | null;
  quantity: number;
  frequency_months: number;
  anchor_date: string | null;
}[] {
  return drafts.map((draft) => ({
    template_id: draft.templateId,
    equipment_label: draft.templateId === null ? draft.label : null,
    quantity: draft.quantity,
    frequency_months: draft.frequencyMonths,
    anchor_date: draft.anchorDate,
  }));
}

export type SetupStep = (typeof SETUP_STEPS)[number]['key'];

/**
 * The service days a visit can be set on. Friday is never one (DECISIONS.md
 * §37: Argaman does not work on Friday) and Saturday is closed by default, so
 * the regular visit day is Sunday to Thursday.
 */
export const VISIT_DAYS = [
  { value: 0, label: 'ראשון' },
  { value: 1, label: 'שני' },
  { value: 2, label: 'שלישי' },
  { value: 3, label: 'רביעי' },
  { value: 4, label: 'חמישי' },
] as const;

export const DEFAULT_VISIT_START = '08:00';

/** The price-list package a first plan is made from (`GET /plan-templates`). */
export interface SetupTemplate {
  id: string;
  visits_per_month: number;
  hours_per_visit: string;
  monthly_price: string;
  sos_hourly_rate: string | null;
}

/**
 * The first plan, all four terms taken from the chosen package — the way the
 * plan screen's "מסלול מהמחירון" fills them, so nobody retypes a price — and
 * the weekly pattern its visits are generated from.
 *
 * The package's monthly count decides how many visits a month (DECISIONS.md
 * §34); the pattern gives the weekday and the hour. A two-visit package is
 * written as biweekly and a four-visit one as weekly, which is what they are;
 * the count, not the cadence, is what the generator obeys. A visit lasts the
 * package's hours.
 */
export function initialPlanFromTemplate(
  template: SetupTemplate,
  choice: { validFrom: string; dayOfWeek: number; startTime: string },
): InitialPlanBody {
  return {
    based_on_template_id: template.id,
    visits_per_month: template.visits_per_month,
    hours_per_visit: template.hours_per_visit,
    monthly_price: template.monthly_price,
    sos_hourly_rate: template.sos_hourly_rate,
    valid_from: choice.validFrom,
    change_reason: 'הקמת לקוח',
    pattern: visitPatternFor({
      visitsPerMonth: template.visits_per_month,
      hoursPerVisit: template.hours_per_visit,
      ...choice,
    }),
  };
}

/**
 * The weekly pattern a plan's visits are generated from: the chosen weekday
 * and hour, lasting the plan's hours, counted from the plan's first day. Also
 * what the plan screen sends for a site that has no pattern yet — a site whose
 * first plan was set there, or a converted lead's — since a plan without one
 * rolls forward no visits at all.
 */
export function visitPatternFor(input: {
  visitsPerMonth: number;
  hoursPerVisit: string;
  validFrom: string;
  dayOfWeek: number;
  startTime: string;
}): InitialPlanBody['pattern'] {
  return {
    frequency: input.visitsPerMonth >= 4 ? 'weekly' : 'biweekly',
    day_of_week: input.dayOfWeek,
    start_time_local: input.startTime,
    duration_minutes: Math.round(Number(input.hoursPerVisit) * 60),
    anchor_date: input.validFrom,
  };
}

/** What the wizard needs to know about the lead it is converting. */
export interface LeadToConvert {
  id: string;
  business_name: string;
  contact_name: string | null;
  phone: string | null;
  address: string | null;
  service_area: string | null;
}

/**
 * "המרה ללקוח" opens the set-up wizard prefilled from the lead (round 2b,
 * DECISIONS.md §5 and §26 as amended 2026-09-29). These are the wizard's own
 * entry params — the names `stepOneFrom` reads on the web and the mobile
 * wizard seeds its state from — plus `lead_id`, which the wizard carries
 * through to its finish so finishing converts the lead instead of creating
 * an unrelated site. The business name prefills both the customer and the
 * branch, exactly as the old conversion form defaulted them; an empty lead
 * field sends no param, so the wizard's own defaults stand.
 */
export function leadWizardParams(lead: LeadToConvert): Record<string, string> {
  const params: Record<string, string> = {
    lead_id: lead.id,
    customer_name: lead.business_name,
    name: lead.business_name,
  };
  const optional: [string, string | null][] = [
    ['address', lead.address],
    ['service_area', lead.service_area],
    ['contact_name', lead.contact_name],
    ['contact_phone', lead.phone],
  ];
  for (const [key, value] of optional) {
    if (value !== null && value.trim() !== '') params[key] = value;
  }
  return params;
}

export interface SetupTechnician {
  id: string;
  full_name: string;
  role: string;
  territory: string | null;
}

/**
 * The technicians to choose the regular one from: those whose service area is
 * the site's first, then everyone else ("אזורים אחרים"), each group by name.
 * Only technicians and senior technicians — the only people a visit may be
 * given to. Areas are compared the way the server stores them: ignoring case
 * and spacing.
 */
export function techniciansForArea<T extends SetupTechnician>(
  employees: readonly T[],
  area: string | null,
): { sameArea: T[]; otherAreas: T[] } {
  const technicians = employees
    .filter((employee) => employee.role === 'technician' || employee.role === 'senior_technician')
    .sort((a, b) => a.full_name.localeCompare(b.full_name, 'he'));
  if (area === null || area.trim() === '') return { sameArea: [], otherAreas: technicians };
  const key = serviceAreaKey(area);
  return {
    sameArea: technicians.filter(
      (employee) => employee.territory !== null && serviceAreaKey(employee.territory) === key,
    ),
    otherAreas: technicians.filter(
      (employee) => employee.territory === null || serviceAreaKey(employee.territory) !== key,
    ),
  };
}
