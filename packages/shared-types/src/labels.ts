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
 * A count in working Hebrew (principle 13): "הוצאה אחת", not "1 הוצאות".
 * `one` is the full singular phrase; `many` is the plural noun the number
 * precedes. Zero reads as a number — a screen with a better empty sentence
 * shows that instead of calling this.
 */
export function hebrewCount(count: number, one: string, many: string): string {
  return count === 1 ? one : `${String(count)} ${many}`;
}
