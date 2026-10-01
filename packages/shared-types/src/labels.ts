import type {
  AttachmentTag,
  ChargeStatus,
  ChargeType,
  CustomerUserRole,
  DevicePlatform,
  EmployeeRole,
  ExpenseCostClass,
  ExpenseFixedKind,
  HourCostInsufficientReason,
  LeadActivityType,
  LeadCallOutcome,
  LeadSource,
  LeadStage,
  OverageStatus,
  PlanType,
  SiteStatus,
  SosStatus,
  TicketPriority,
  TicketStatus,
  VisitAssignmentRole,
  VisitFrequency,
  VisitStatus,
} from './enums.ts';
import {
  TECHNICIAN_HOUR_COST_MIN_FIELD_CREW_EXPENSES,
  TECHNICIAN_HOUR_COST_MIN_WORKED_HOURS,
} from './constants.ts';

/**
 * What each enum value is called in the interface.
 *
 * The whole product is in Hebrew, and every one of these values is shown to
 * somebody — a technician reading a day list, a customer reading their own
 * ticket, the office reading a queue. Keeping the names beside the enum they
 * belong to means one wording per value across the Admin web and both apps,
 * instead of three screens each inventing their own word for `incomplete`.
 *
 * Written as exhaustive records rather than lookups with a fallback: adding a
 * value to an enum without naming it is then a compile error rather than a
 * screen that shows a raw identifier to a customer.
 */

export const TICKET_STATUS_LABELS: Readonly<Record<TicketStatus, string>> = {
  open: 'פתוחה',
  assigned_to_visit: 'משויכת לביקור',
  in_progress: 'בטיפול',
  done: 'הושלמה',
  incomplete: 'הטיפול לא הושלם',
  cancelled: 'בוטלה',
};

export const TICKET_PRIORITY_LABELS: Readonly<Record<TicketPriority, string>> = {
  low: 'נמוכה',
  normal: 'רגילה',
  high: 'גבוהה',
  sos: 'חירום',
};

export const VISIT_STATUS_LABELS: Readonly<Record<VisitStatus, string>> = {
  scheduled: 'מתוכנן',
  in_progress: 'בביצוע',
  completed: 'הביקור הושלם',
  cancelled: 'בוטל',
};

export const VISIT_ASSIGNMENT_ROLE_LABELS: Readonly<Record<VisitAssignmentRole, string>> = {
  primary: 'טכנאי ראשי',
  assisting: 'טכנאי מסייע',
};

export const SOS_STATUS_LABELS: Readonly<Record<SosStatus, string>> = {
  open: 'פתוחה',
  claimed: 'נלקחה',
  en_route: 'בדרך',
  escalated: 'הוסלמה',
  resolved: 'טופלה',
  closed_without_service: 'נסגרה מנהלית ללא ביצוע',
};

/**
 * The four maps below name values a customer is shown as well as the office.
 *
 * An overage status and a charge type both reach the account owner's phone —
 * they are asked to approve the first and they pay for the second — so the
 * wording lives beside the enum rather than inside one application, and the
 * word the office uses is the word the customer reads.
 */
export const OVERAGE_STATUS_LABELS: Readonly<Record<OverageStatus, string>> = {
  pending_customer_approval: 'ממתין לאישור הלקוח',
  pending_manual_approval: 'ממתין לאישור ידני',
  approved: 'אושר על ידי הלקוח',
  rejected: 'נדחה',
  management_reviewed: 'נסקר בהנהלה',
};

export const CHARGE_TYPE_LABELS: Readonly<Record<ChargeType, string>> = {
  plan_monthly: 'מנוי חודשי',
  sos: 'קריאת חירום',
  overage: 'זמן נוסף',
  quote_work: 'עבודה לפי הצעת מחיר',
  surcharge: 'תוספת מאושרת',
};

export const CHARGE_STATUS_LABELS: Readonly<Record<ChargeStatus, string>> = {
  unpaid: 'לא שולם',
  paid: 'שולם',
};

export const PLAN_TYPE_LABELS: Readonly<Record<PlanType, string>> = {
  standard: 'רגיל',
  frozen: 'מוקפא',
};

export const EMPLOYEE_ROLE_LABELS: Readonly<Record<EmployeeRole, string>> = {
  owner_admin: 'הנהלה',
  senior_technician: 'טכנאי בכיר',
  office_staff: 'משרד',
  technician: 'טכנאי',
};

export const CUSTOMER_USER_ROLE_LABELS: Readonly<Record<CustomerUserRole, string>> = {
  primary_account_owner: 'בעל חשבון',
  site_employee: 'עובד בסניף',
};

export const SITE_STATUS_LABELS: Readonly<Record<SiteStatus, string>> = {
  active: 'פעיל',
  frozen: 'מוקפא',
  cancelled: 'בוטל',
};

export const ATTACHMENT_TAG_LABELS: Readonly<Record<AttachmentTag, string>> = {
  before: 'לפני',
  after: 'אחרי',
  general: 'כללי',
};

/**
 * The upload states OFFLINE_SYNC_SPEC.md section 6 asks the interface to keep
 * visible: a ticket can be closed with its photo still on the device, and the
 * person who closed it needs to be able to see that.
 */
export const UPLOAD_STATUS_LABELS: Readonly<Record<string, string>> = {
  pending: 'ממתין להעלאה',
  uploaded: 'הועלה',
  failed: 'ההעלאה נכשלה',
};

/**
 * Names a value that arrived as a plain string.
 *
 * Some responses serialise an enum as text, so the compiler cannot prove the
 * value is in range. Falling back to the raw value keeps a screen readable
 * rather than blank if the server ever ships a value this client predates.
 */
export function labelFor(labels: Readonly<Record<string, string>>, value: string): string {
  return labels[value] ?? value;
}

// ---------------------------------------------------------------------------
// CRM
// ---------------------------------------------------------------------------

export const LEAD_SOURCE_LABELS: Readonly<Record<LeadSource, string>> = {
  website: 'אינטרנט',
  whatsapp: 'וואטסאפ',
  phone: 'טלפון',
  referral: 'המלצה',
  outbound: 'פנייה יזומה',
  other: 'אחר',
};

export const LEAD_STAGE_LABELS: Readonly<Record<LeadStage, string>> = {
  new: 'חדש',
  contacted: 'נוצר קשר',
  needs_discovery: 'בירור צרכים',
  visit_meeting: 'פגישה או סיור',
  quote_sent: 'נשלחה הצעת מחיר',
  negotiation: 'משא ומתן',
  won: 'נסגר בהצלחה',
  lost: 'לא נסגר',
};

/**
 * What the timeline says happened.
 *
 * Phrased as a completed act rather than as a field name, because this is read
 * by a person scanning a conversation's history and not by a developer reading
 * a log.
 */
export const LEAD_ACTIVITY_LABELS: Readonly<Record<LeadActivityType, string>> = {
  created: 'הליד נוצר',
  details_changed: 'עודכנו פרטים',
  assignment_changed: 'שינוי אחראי',
  stage_changed: 'שינוי שלב',
  follow_up_scheduled: 'נקבע מעקב',
  follow_up_changed: 'מועד המעקב שונה',
  follow_up_completed: 'המעקב בוצע',
  note_added: 'הערה',
  call_logged: 'שיחה',
  quote_linked: 'שויכה הצעת מחיר',
  won: 'נסגר בהצלחה',
  lost: 'נסגר ללא עסקה',
  converted: 'הומר ללקוח',
};

export const LEAD_CALL_OUTCOME_LABELS: Readonly<Record<LeadCallOutcome, string>> = {
  answered: 'נענה',
  no_answer: 'לא נענה',
  call_back: 'ביקש לחזור אליו',
};

// ---------------------------------------------------------------------------
// Expenses (DECISIONS.md §41)
// ---------------------------------------------------------------------------

export const EXPENSE_COST_CLASS_LABELS: Readonly<Record<ExpenseCostClass, string>> = {
  direct: 'ישירה',
  fixed: 'קבועה',
};

export const EXPENSE_FIXED_KIND_LABELS: Readonly<Record<ExpenseFixedKind, string>> = {
  field_crew: 'צוות שטח',
  overhead: 'תקורה',
};

/** One classification in words: "ישירה", or "קבועה · צוות שטח". */
export function expenseClassificationLabel(
  costClass: string,
  fixedKind: string | null | undefined,
): string {
  const head = labelFor(EXPENSE_COST_CLASS_LABELS, costClass);
  return fixedKind == null ? head : `${head} · ${labelFor(EXPENSE_FIXED_KIND_LABELS, fixedKind)}`;
}

export const HOUR_COST_INSUFFICIENT_REASON_LABELS: Readonly<
  Record<HourCostInsufficientReason, string>
> = {
  too_few_field_crew_expenses: `נרשמו פחות מ-${String(TECHNICIAN_HOUR_COST_MIN_FIELD_CREW_EXPENSES)} הוצאות צוות שטח בחודש`,
  too_few_worked_hours: `פחות מ-${String(TECHNICIAN_HOUR_COST_MIN_WORKED_HOURS)} שעות עבודה בפועל בחודש (ביקורים שהסתיימו וקריאות חירום עם הגעה ועזיבה)`,
};

export const DEVICE_PLATFORM_LABELS: Readonly<Record<DevicePlatform, string>> = {
  ios: 'iPhone',
  android: 'Android',
  web: 'דפדפן',
};

/**
 * Where an emergency call stands with billing (DECISIONS.md §39), in the words
 * the SOS screens use, on the web and the phone.
 */
export const SOS_BILLING_STATUS_LABELS: Readonly<Record<string, string>> = {
  not_applicable: 'לא רלוונטי',
  no_arrival: 'לא נרשמה הגעה — אינה מחויבת',
  awaiting_management_decision: 'נסגרה בלי חתימת יציאה — ממתינה להחלטת הנהלה',
  billable: 'תחויב בהרצת החיובים, מהגעה ליציאה',
  charged: 'חויבה',
  waived: 'ההנהלה החליטה שלא לחייב',
};

/** A catalog surcharge on a piece of work (DECISIONS.md §40). */
export const SURCHARGE_STATUS_LABELS: Readonly<Record<string, string>> = {
  pending_approval: 'ממתינה לאישור הלקוח',
  approved: 'אושרה על ידי הלקוח',
  declined: 'נדחתה',
  cancelled: 'בוטלה',
};

/** How the customer's decision on a surcharge reached Argaman. */
export const SURCHARGE_CHANNEL_LABELS: Readonly<Record<string, string>> = {
  in_app: 'באפליקציה',
  phone: 'בטלפון',
  whatsapp: 'בוואטסאפ',
  email: 'בדוא"ל',
  in_person: 'פנים אל פנים',
};

/**
 * A test SOS call (release gates item 25): opened by the office or management
 * with `test_mode`, every notification of it went to the sink and none to a
 * person. Shown on the call wherever it is listed or read, web and phone.
 */
export const SOS_TEST_CALL_LABEL = 'קריאת בדיקה';
export const SOS_TEST_CALL_EXPLANATION =
  'קריאת בדיקה: כל ההתראות שלה נרשמות ביעד הבדיקה ואינן נשלחות לאף אדם.';

// ---------------------------------------------------------------------------
// Free-text and API-string vocabulary (round 2c, principle 13): values that
// reach the screen as plain strings rather than typed enums. One table here,
// read by the web and both phone surfaces, so no screen shows the raw value.
// ---------------------------------------------------------------------------

/**
 * How a payment is entered from now on: a closed Hebrew list. The column
 * itself stays free text — these are the values the entry field offers, and
 * "אחר" opens a text box — so no migration and no API change ride on this.
 */
export const PAYMENT_METHOD_OPTIONS = [
  'העברה בנקאית',
  'מזומן',
  'צ׳ק',
  'כרטיס אשראי',
  'אחר',
] as const;

/**
 * Legacy machine-ish spellings already sitting in the data, mapped to the
 * Hebrew the closed list uses. A value not in the table is shown as it is —
 * most rows already hold Hebrew.
 */
export const PAYMENT_METHOD_LABELS: Readonly<Record<string, string>> = {
  bank_transfer: 'העברה בנקאית',
  wire: 'העברה בנקאית',
  cash: 'מזומן',
  check: 'צ׳ק',
  cheque: 'צ׳ק',
  credit_card: 'כרטיס אשראי',
  card: 'כרטיס אשראי',
  other: 'אחר',
};

/** The one call every payment-method cell goes through. */
export function paymentMethodLabel(value: string | null | undefined): string {
  if (value == null || value.trim() === '') return '—';
  return labelFor(PAYMENT_METHOD_LABELS, value);
}

/**
 * A stored file's kind, for people: an attachment row says "תמונה", never
 * "image/jpeg". Anything that is not an image is simply a file.
 */
export function fileTypeLabel(mime: string | null | undefined): string {
  if (mime == null || mime.trim() === '') return 'קובץ';
  return mime.startsWith('image/') ? 'תמונה' : 'קובץ';
}

/** Where an import run came from (the CRM import's `external_source`). */
export const IMPORT_SOURCE_LABELS: Readonly<Record<string, string>> = {
  airtable: 'איירטייבל',
};

/**
 * A user account's standing — customer users and site rows serialise it as a
 * plain string in some payloads, so the table is by value, not by enum.
 */
export const ACCOUNT_STATUS_LABELS: Readonly<Record<string, string>> = {
  active: 'פעיל',
  disabled: 'מושבת',
  frozen: 'מוקפא',
  cancelled: 'בוטל',
};

export const VISIT_FREQUENCY_LABELS: Readonly<Record<VisitFrequency, string>> = {
  weekly: 'שבועי',
  biweekly: 'דו-שבועי',
  custom: 'מותאם אישית',
};

/** Who acted, in the audit log, when the row names a type rather than a person. */
export const AUDIT_ACTOR_TYPE_LABELS: Readonly<Record<string, string>> = {
  employee: 'עובד',
  customer_user: 'משתמש לקוח',
  system: 'המערכת',
};

/**
 * The kinds of record the audit log names, in words (owner instruction 7ז,
 * 2026-09-24). Every `entityType` the server writes; a test holds the two
 * lists together. One table here since round 2d (item 1.3): the web and the
 * phone read it for display, and the server reads it so `GET /audit-log?q=`
 * can match the Hebrew words a person actually types — the codes live only in
 * the database. Kept as `Record<string, string>` rather than a closed union:
 * the value is stored as free text, and an entry written by a future feature
 * should display as its raw value rather than blank the row.
 */
export const AUDIT_ENTITY_LABELS: Readonly<Record<string, string>> = {
  sites: 'סניף',
  customers: 'לקוח',
  employee_salaries: 'רשומת שכר',
  site_plans: 'מסלול של סניף',
  plan_templates: 'מסלול במחירון',
  maintenance_rate_tiers: 'תעריף אחזקה',
  maintenance_catalog_items: 'פריט במחירון האחזקה',
  maintenance_surcharges: 'תוספת במחירון האחזקה',
  sos_trigger_reasons: 'עילת חירום',
  visits: 'ביקור',
  tickets: 'תקלה',
  sos_requests: 'קריאת חירום',
  site_contract_terms: 'תנאי חוזה',
  customer_payment_terms: 'תנאי תשלום',
  surcharge_applications: 'תוספת לעבודה',
  time_overages: 'בקשה לזמן נוסף',
  quotes: 'הצעת מחיר',
  leads: 'ליד',
  lead_import_runs: 'ייבוא לידים',
  charges: 'חיוב',
  credit_notes: 'זיכוי',
  expenses: 'הוצאה',
  expense_categories: 'קטגוריית הוצאה',
  excel_import_batches: 'ייבוא הוצאות',
  technician_hour_cost_overrides: 'עלות שעת טכנאי',
  employees: 'עובד',
  customer_users: 'משתמש לקוח',
  device_tokens: 'מכשיר',
  offline_reconciliation_items: 'עבודה שלא נשלחה',
  site_maintenance_plan_rows: 'שורת תחזוקה מונעת',
  visit_maintenance_completions: 'ביצוע תחזוקה מונעת',
};

/** The audit actions, in the words of the thing that happened. */
export const AUDIT_ACTION_LABELS: Readonly<Record<string, string>> = {
  'site.created': 'נוצר סניף',
  'site.updated': 'עודכן סניף',
  'site.cancelled': 'בוטל סניף',
  'ticket.created': 'נפתחה תקלה',
  'ticket.status_changed': 'שינוי סטטוס תקלה',
  'ticket.cancelled': 'ביטול תקלה',
  'visit.assigned': 'שיבוץ לביקור',
  'visit.unassigned': 'ביטול שיבוץ לביקור',
  'visit.status_changed': 'שינוי סטטוס ביקור',
  'visit.cancelled': 'ביטול ביקור',
  'plan.changed': 'שינוי מסלול',
  'plan.frozen': 'הקפאת מסלול',
  'plan_template.created': 'מסלול חדש במחירון',
  'plan_template.updated': 'עדכון מסלול במחירון',
  'maintenance_catalog.created': 'הוספה למחירון האחזקה',
  'maintenance_catalog.updated': 'עדכון במחירון האחזקה',
  'sos.created': 'נפתחה קריאת חירום',
  'sos.claimed': 'לקיחת קריאת חירום',
  'sos.status_changed': 'שינוי סטטוס קריאת חירום',
  'sos.escalated': 'הסלמת קריאת חירום',
  'sos.resolved': 'סגירת קריאת חירום',
  'overage.created': 'נפתחה בקשה לזמן נוסף',
  'overage.raised': 'בקשת זמן נוסף',
  'overage.approved': 'אישור חריגה',
  'overage.rejected': 'דחיית חריגה',
  'overage.management_reviewed': 'סקירת הנהלה לחריגה',
  'quote.created': 'נפתחה הצעת מחיר',
  'quote.approved': 'אישור הנהלה להצעת מחיר',
  'quote.recorded': 'רישום תוצאת הצעת מחיר',
  'charge.created': 'הונפק חיוב',
  'charge.paid': 'חיוב שולם',
  'credit_note.issued': 'הונפק זיכוי',
  'expense.recorded': 'נרשמה הוצאה',
  'expense.imported': 'ייבוא הוצאות',
  'technician_hour_cost.overridden': 'הוזנה ידנית עלות שעת טכנאי',
  'role.changed': 'שינוי תפקיד',
  'employee.status_changed': 'שינוי מצב עובד',
  'customer_user.disabled': 'השבתת משתמש לקוח',
  'customer_user.enabled': 'הפעלת משתמש לקוח',
  'customer_user.access_changed': 'שינוי הרשאות סניפים',
  'customer_user.updated': 'עדכון פרטי משתמש לקוח',
  'tenant_boundary.override_used': 'שימוש בגישת-על חריגה',
  'tenant_boundary.override_changed': 'הדלקה או כיבוי של גישת-על חריגה',
  'tenant_boundary.override_refused': 'ניסיון נדחה להדליק גישת-על חריגה',
  'expense_category.created': 'נוספה קטגוריית הוצאה',
  'expense_category.updated': 'עודכנה קטגוריית הוצאה',
  'preferences.demo_data_changed': 'שינוי הצגת נתוני הדגמה',
  'lead.created': 'נוצר ליד',
  'lead.updated': 'עודכנו פרטי ליד',
  'lead.assigned': 'שינוי אחראי לליד',
  'lead.stage_changed': 'שינוי שלב בליד',
  'lead.follow_up_changed': 'שינוי מועד מעקב',
  'lead.won': 'ליד נסגר בהצלחה',
  'lead.lost': 'ליד נסגר ללא עסקה',
  'lead.converted': 'המרת ליד ללקוח',
  'lead.deleted': 'מחיקת ליד',
  'lead.imported': 'ייבוא לידים מה־CRM הזמני',
  'customer.created': 'נוצר לקוח',
  'customer.updated': 'עדכון פרטי לקוח',
  'device_token.registered': 'רישום מכשיר להתראות',
  'device_token.revoked': 'ביטול מכשיר להתראות',
  'employee.invited': 'הזמנת עובד',
  'employee.bootstrapped': 'הקמת מנהל ראשון לסביבה',
  'offline_work.submitted': 'העברת עבודה שלא נשלחה לטיפול המשרד',
  'offline_work.resolved': 'טיפול בעבודה שלא נשלחה',
  'customer_user.invited': 'הזמנת משתמש לקוח',
  'identity.password_reset_sent': 'נשלח קישור לאיפוס סיסמה',
  'identity.initial_password_created': 'נוצר עובד עם סיסמה ראשונית',
  'identity.initial_password_reset': 'איפוס סיסמה עם סיסמה ראשונית',
  'mfa.recovery_codes_generated': 'הונפקו קודי שחזור לאימות הדו-שלבי',
  'mfa.recovery_code_used': 'שימוש בקוד שחזור — האימות הדו-שלבי הוסר',
  'mfa.recovery_code_rejected': 'ניסיון כושל בקוד שחזור',
  'mfa.factor_removed': 'הסרת אימות דו-שלבי',
  'mfa.reset': 'איפוס אימות דו-שלבי לעובד',
  'sos.assigned': 'שיוך טכנאי לקריאת חירום',
  'sos.departed': 'רישום יציאת טכנאי מקריאת חירום',
  'sos.treated': 'תיעוד טיפול בקריאת חירום',
  'sos.billing_decided': 'החלטת הנהלה על חיוב קריאת חירום',
  'contract_terms.created': 'גרסה חדשה של תנאי חוזה',
  'customer_payment_terms.created': 'גרסה חדשה של תנאי תשלום',
  'ticket.tier_set': 'בחירת עבודה מהמחירון לתקלה',
  'surcharge.requested': 'הוצעה תוספת לעבודה',
  'surcharge.decided': 'החלטה על תוספת',
  'import.duplicate_confirmed': 'אישור ייבוא קובץ זהה לייבוא קודם',
  'expense.corrected': 'תיקון הוצאה (שורת תיקון)',
  'customer.archived': 'העברת לקוח לארכיון',
  'customer.restored': 'החזרת לקוח מהארכיון',
  'employee.updated': 'עדכון פרטי עובד',
  'visit.customer_responded': 'תשובת הלקוח לביקור',
  'visit.change_request_resolved': 'סימון בקשת שינוי מועד כטופלה',
  'maintenance_plan.row_added': 'נוספה שורת תחזוקה מונעת',
  'maintenance_plan.row_updated': 'עודכנה שורת תחזוקה מונעת',
  'maintenance_plan.row_disabled': 'הושבתה שורת תחזוקה מונעת',
  'maintenance_plan.row_enabled': 'הופעלה מחדש שורת תחזוקה מונעת',
  'maintenance_plan.row_completed': 'סומן ביצוע תחזוקה מונעת בביקור',
  'salary.recorded': 'נרשמה רשומת שכר לעובד',
  'impersonation.started': 'נכנס למצב הצגה כמשתמש אחר',
  'impersonation.ended': 'יצא ממצב הצגה',
};

/**
 * The audit codes whose Hebrew label (or raw code) contains the searched
 * text. This is how `GET /audit-log?q=` matches what a person types: the
 * database holds `plan.changed`, the person types "מסלול", and the server —
 * which owns no screen — asks this shared table which codes those words name.
 */
export function auditCodesMatching(labels: Readonly<Record<string, string>>, q: string): string[] {
  const needle = q.toLowerCase();
  return Object.entries(labels)
    .filter(([code, label]) => label.includes(q) || code.toLowerCase().includes(needle))
    .map(([code]) => code);
}

/**
 * The preventive-maintenance frequencies, in the words of the plan screen
 * and the wizard (round 2d part 2, decision 1). A closed list — the schema
 * refuses anything else.
 */
export const MAINTENANCE_FREQUENCY_LABELS: Readonly<Record<number, string>> = {
  1: 'כל חודש',
  2: 'כל חודשיים',
  3: 'כל 3 חודשים',
  6: 'כל 6 חודשים',
  12: 'כל 12 חודשים',
};

/**
 * A count in working Hebrew (principle 13): "הוצאה אחת", not "1 הוצאות".
 * `one` is the full singular phrase; `many` is the plural noun the number
 * precedes. Zero reads as a number — a screen with a better empty sentence
 * shows that instead of calling this.
 */
export function hebrewCount(count: number, one: string, many: string): string {
  return count === 1 ? one : `${String(count)} ${many}`;
}
