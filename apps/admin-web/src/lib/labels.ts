import type {
  ChargeStatus,
  ChargeType,
  ChecklistItemResult,
  CustomerUserRole,
  EmployeeRole,
  ImportBatchStatus,
  NotificationChannel,
  NotificationDeliveryStatus,
  OverageStatus,
  QuoteOutcome,
  QuoteSource,
  SosStatus,
  TicketPriority,
  TicketStatus,
  VisitStatus,
} from '@argaman/shared-types';
import { SOS_ARRIVAL_SLA_HOURS, SOS_HOURLY_RATE_OPTIONS } from '@argaman/shared-types';

/**
 * Every enumerated value, in Hebrew, in one place.
 *
 * The interface is Hebrew-first, and a status shown in English is a status
 * nobody in the office reads. Keeping the maps here rather than beside each
 * screen means one wording per concept: a ticket that is `done` is "הושלמה"
 * on the list, on the detail page and in the audit trail.
 *
 * Every map is `Record<Enum, string>`, so adding a value to
 * `@argaman/shared-types` without translating it is a compile error rather
 * than a screen showing `pending_manual_approval` to a person.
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

export const SOS_STATUS_LABELS: Readonly<Record<SosStatus, string>> = {
  open: 'פתוחה',
  claimed: 'נלקחה',
  en_route: 'בדרך',
  escalated: 'הוסלמה',
  resolved: 'טופלה',
  closed_without_service: 'נסגרה מנהלית ללא ביצוע',
};

export const OVERAGE_STATUS_LABELS: Readonly<Record<OverageStatus, string>> = {
  pending_customer_approval: 'ממתין לאישור הלקוח',
  pending_manual_approval: 'ממתין לאישור ידני',
  approved: 'אושר על ידי הלקוח',
  rejected: 'נדחה',
  management_reviewed: 'נסקר בהנהלה',
};

export const QUOTE_OUTCOME_LABELS: Readonly<Record<QuoteOutcome, string>> = {
  pending: 'ממתינה להחלטת הלקוח',
  accepted: 'התקבלה',
  declined: 'נדחתה',
};

export const QUOTE_SOURCE_LABELS: Readonly<Record<QuoteSource, string>> = {
  technician_identified: 'זוהתה על ידי טכנאי',
  customer_requested: 'בקשת לקוח',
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

export const NOTIFICATION_CHANNEL_LABELS: Readonly<Record<NotificationChannel, string>> = {
  in_app: 'באפליקציה',
  push: 'התראת דחיפה',
  whatsapp: 'וואטסאפ',
  sms: 'מסרון',
  email: 'דוא״ל',
};

export const DELIVERY_STATUS_LABELS: Readonly<Record<NotificationDeliveryStatus, string>> = {
  pending: 'ממתינה',
  sent: 'נשלחה',
  failed: 'נכשלה',
  delivered: 'נמסרה',
};

export const IMPORT_STATUS_LABELS: Readonly<Record<ImportBatchStatus, string>> = {
  uploaded: 'הועלה',
  validated: 'עבר בדיקה',
  previewed: 'בתצוגה מקדימה',
  confirmed: 'אושר',
  imported: 'יובא',
  failed: 'נכשל',
};

export const EMPLOYEE_ROLE_LABELS: Readonly<Record<EmployeeRole, string>> = {
  owner_admin: 'הנהלה',
  senior_technician: 'טכנאי בכיר',
  office_staff: 'עובדת משרד',
  technician: 'טכנאי',
};

export const CUSTOMER_USER_ROLE_LABELS: Readonly<Record<CustomerUserRole, string>> = {
  primary_account_owner: 'בעל חשבון ראשי',
  site_employee: 'עובד בסניף',
};

export const CHECKLIST_RESULT_LABELS: Readonly<Record<ChecklistItemResult, string>> = {
  pass: 'תקין',
  fail: 'נמצא ליקוי',
  not_applicable: 'לא רלוונטי',
};

/** `active` / `frozen` / `cancelled` / `disabled`, shared by several resources. */
export const STATUS_LABELS: Readonly<Record<string, string>> = {
  active: 'פעיל',
  frozen: 'מוקפא',
  cancelled: 'מבוטל',
  disabled: 'מושבת',
};

export const EXPENSE_SOURCE_LABELS: Readonly<Record<string, string>> = {
  manual: 'הוזן ידנית',
  excel_import: 'יובא מאקסל',
};

/**
 * Audit actions, in the words of the thing that happened.
 *
 * A `Record<string, string>` rather than a closed union: the action is stored
 * as free text in `audit_log`, and an entry written by a future feature should
 * still display as its own action rather than blanking the row. Unknown
 * actions fall through to the raw value.
 */
/**
 * The kinds of record the audit log names, in words (owner instruction 7ז,
 * 2026-09-24). Every `entityType` the server writes; a test holds the two
 * lists together.
 */
export const AUDIT_ENTITY_LABELS: Readonly<Record<string, string>> = {
  sites: 'סניף',
  customers: 'לקוח',
  site_plans: 'מסלול של סניף',
  plan_templates: 'מסלול במחירון',
  maintenance_rate_tiers: 'תעריף אחזקה',
  maintenance_catalog_items: 'פריט במחירון האחזקה',
  maintenance_surcharges: 'תוספת במחירון האחזקה',
  sos_trigger_reasons: 'עילת חירום',
  visits: 'ביקור',
  tickets: 'קריאה',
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
};

export const AUDIT_ACTION_LABELS: Readonly<Record<string, string>> = {
  'site.created': 'נוצר סניף',
  'site.updated': 'עודכן סניף',
  'site.cancelled': 'בוטל סניף',
  'ticket.created': 'נפתחה קריאה',
  'ticket.status_changed': 'שינוי סטטוס קריאה',
  'ticket.cancelled': 'ביטול קריאה',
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
  'sos.billing_decided': 'החלטת הנהלה על חיוב קריאת חירום',
  'contract_terms.created': 'גרסה חדשה של תנאי חוזה',
  'customer_payment_terms.created': 'גרסה חדשה של תנאי תשלום',
  'ticket.tier_set': 'בחירת עבודה מהמחירון לקריאה',
  'surcharge.requested': 'הוצעה תוספת לעבודה',
  'surcharge.decided': 'החלטה על תוספת',
  'import.duplicate_confirmed': 'אישור ייבוא קובץ זהה לייבוא קודם',
  'expense.corrected': 'תיקון הוצאה (שורת תיקון)',
  'customer.archived': 'העברת לקוח לארכיון',
  'customer.restored': 'החזרת לקוח מהארכיון',
  'employee.updated': 'עדכון פרטי עובד',
  'visit.customer_responded': 'תשובת הלקוח לביקור',
  'visit.change_request_resolved': 'סימון בקשת שינוי מועד כטופלה',
};

/** The event a notification was raised for. Free text for the same reason. */
export const EVENT_TYPE_LABELS: Readonly<Record<string, string>> = {
  visit_scheduled: 'נקבע ביקור',
  visit_cancelled: 'בוטל ביקור',
  visit_completed: 'הושלם ביקור',
  visit_change_requested: 'לקוח ביקש לשנות מועד ביקור',
  technician_en_route: 'טכנאי בדרך',
  ticket_created: 'נפתחה קריאה',
  ticket_assigned_to_visit: 'קריאה שויכה לביקור',
  ticket_completed: 'קריאה הושלמה',
  ticket_incomplete: 'קריאה לא הושלמה',
  ticket_cancelled: 'קריאה בוטלה',
  sos_created: 'נפתחה קריאת חירום',
  sos_claimed: 'קריאת חירום נלקחה',
  sos_en_route: 'טכנאי בדרך לקריאת חירום',
  sos_escalated: 'קריאת חירום הוסלמה',
  sos_resolved: 'קריאת חירום טופלה',
  sos_closed_without_service: 'קריאת חירום נסגרה מנהלית ללא ביצוע',
  sos_reminder_due: 'תזכורת לקריאת חירום',
  sos_manual_handling_required: 'קריאת חירום דורשת טיפול ידני',
  sos_departed: 'טכנאי יצא מקריאת חירום',
  sos_billing_decided: 'החלטת הנהלה על חיוב קריאת חירום',
  surcharge_approval_needed: 'תוספת ממתינה לאישור הלקוח',
  surcharge_decided: 'התקבלה החלטה על תוספת',
  overage_approval_needed: 'חריגה ממתינה לאישור',
  overage_customer_decided: 'הלקוח החליט על חריגה',
  overage_management_reviewed: 'חריגה נסקרה בהנהלה',
  quote_recorded: 'נרשמה תוצאת הצעת מחיר',
  charge_created: 'הונפק חיוב',
  charge_paid: 'חיוב שולם',
  credit_note_issued: 'הונפק זיכוי',
  plan_changed: 'שונה מסלול',
  plan_frozen: 'הוקפא מסלול',
};

/**
 * What to call an error the API refused a form with.
 *
 * Only the codes a screen can do something about are listed. Anything else
 * falls back to the message the API sent, which is already written to be shown
 * to a person (API_CONTRACTS.md §2).
 */
export const ERROR_LABELS: Readonly<Record<string, string>> = {
  VALIDATION_FAILED: 'אחד השדות אינו תקין.',
  ROLE_NOT_PERMITTED: 'אין לך הרשאה לבצע פעולה זו.',
  FORBIDDEN: 'הפריט אינו שייך לך.',
  CROSS_TENANT_ACCESS_DENIED: 'הפריט המבוקש לא נמצא.',
  NOT_FOUND: 'הפריט המבוקש לא נמצא.',
  CONFLICT: 'הפעולה מתנגשת עם רשומה קיימת.',
  VERSION_CONFLICT: 'הרשומה עודכנה במקום אחר. רעננו ונסו שוב.',
  INVALID_STATUS_TRANSITION: 'לא ניתן לבצע את המעבר הזה.',
  MISSING_IDEMPOTENCY_KEY: 'הבקשה נשלחה ללא מפתח ייחודיות.',
  INTERNAL_ERROR: 'אירעה שגיאה. נסו שוב.',
  // The second factor (Doc 2 §19.2): a session that has not answered it yet.
  MFA_REQUIRED: 'נדרש קוד אימות מאפליקציית האימות. היכנסו שוב למערכת.',
  MFA_ENROLLMENT_REQUIRED: 'יש להגדיר אימות דו-שלבי לחשבון לפני שממשיכים.',
  IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD: 'הבקשה נשלחה שוב עם תוכן שונה. רעננו ונסו שוב.',

  // Business refusals a person will actually meet. Each one is a rule
  // somebody decided, so it is worth saying which rule rather than falling
  // back to a general apology.
  QUOTE_REQUIRES_MANAGEMENT_APPROVAL: 'הצעת מחיר שאינה לפי מחירון דורשת אישור הנהלה לפני סגירה.',
  OVERAGE_MANAGEMENT_REVIEW_REQUIRED: 'סקירת הנהלה לחריגה מתבצעת על ידי ההנהלה בלבד.',
  MANUAL_APPROVAL_REQUIRES_OFFICE_STAFF: 'תיעוד אישור ידני מתבצע על ידי המשרד או ההנהלה.',
  OVERAGE_WITHIN_TOLERANCE: 'החריגה בתוך הסבילות ואינה דורשת אישור.',
  // The overage form's own refusals, before anything is sent (lib/overage-form.ts).
  OVERAGE_MINUTES_INVALID: 'יש להזין את הזמן הנוסף בדקות שלמות, בין 1 ל־1440.',
  OVERAGE_COST_INVALID: 'העלות המוערכת חייבת להיות סכום בשקלים, עם עד שתי ספרות אחרי הנקודה.',
  OVERAGE_REASON_REQUIRED: 'יש לכתוב את סיבת החריגה.',
  RECONCILIATION_NOTE_REQUIRED: 'יש לבחור מה נעשה ולתעד את הטיפול.',
  CANCELLATION_WINDOW_CLOSED: 'חלון הביטול נסגר.',
  VISIT_CHANGE_WINDOW_CLOSED: 'לא ניתן לשנות ביקור בפחות משבוע — פנו למשרד.',
  PLAN_DOWNGRADE_NOT_PERMITTED: 'לא ניתן להוריד מסלול. שינוי מסלול הוא שדרוג בלבד.',
  PLAN_NOTICE_PERIOD_NOT_MET: 'שינוי מסלול דורש הודעה מראש. בחרו תאריך מאוחר יותר.',
  PLAN_VERSION_OVERLAP: 'קיימת כבר גרסת מסלול בתאריכים האלה.',
  NO_ACTIVE_PLAN: 'לסניף אין מסלול בתוקף.',
  PARTIAL_PAYMENT_NOT_SUPPORTED: 'המערכת אינה תומכת בתשלום חלקי. יש לרשום תשלום מלא.',
  CHARGE_ALREADY_PAID: 'החיוב כבר שולם.',
  CREDIT_EXCEEDS_CHARGE:
    'זיכוי אינו יכול להיות גדול ממה שנשאר מהחיוב שהוא מתקן (כולל מע״מ, בניכוי זיכויים קודמים).',
  CREDIT_EXCEEDS_BALANCE:
    'זיכוי אינו יכול להיות גדול מהיתרה הפתוחה של הלקוח. זיכוי מתקן חוב של הלקוח, ואינו יוצר חוב של ארגמן כלפיו.',
  PAYMENT_EXCEEDS_BALANCE:
    'התשלום גדול מהיתרה הפתוחה של הלקוח. תשלום מסלק חוב של הלקוח, ואינו יוצר חוב של ארגמן כלפיו.',
  PAYMENT_RECORDING_OWNER_ADMIN_ONLY: 'רישום תשלום מתבצע על ידי ההנהלה בלבד.',
  IMPORT_VALIDATION_FAILED: 'הקובץ לא עבר בדיקה. תקנו את השורות השגויות והעלו מחדש.',
  IMPORT_BATCH_NOT_CONFIRMABLE: 'לא ניתן לאשר את הייבוא במצב הנוכחי.',
  // Both import screens meet these two (release gates, item 22); without them
  // the person read only "הפעולה נכשלה".
  IMPORT_DUPLICATE_UNCONFIRMED:
    'הקובץ זהה לייבוא קודם. כדי לייבא אותו שוב יש לסמן שקראתם את האזהרה ולאשר שוב.',
  RATE_LIMITED: 'בוצעו יותר מדי בקשות בזמן קצר. נסו שוב מאוחר יותר.',
  TICKET_PHOTO_REQUIRED: 'לא ניתן לסגור קריאה ללא תמונת סיום.',
  INCOMPLETE_REASON_REQUIRED: 'יש לציין סיבה לאי-השלמת הקריאה.',
  TICKET_REQUIRES_VISIT: 'קריאה חייבת להיות משויכת לביקור.',
  SOS_ESCALATION_REQUIRES_CLAIM: 'רק טכנאי שלקח את הקריאה יכול להסלים אותה.',
  SOS_ESCALATION_TECHNICIAN_ONLY: 'הסלמה מתבצעת על ידי הטכנאי בשטח.',
  SOS_ALREADY_CLAIMED: 'קריאת החירום כבר נלקחה על ידי טכנאי אחר.',
  UNSUPPORTED_FILE_TYPE: 'סוג הקובץ אינו נתמך.',
  FILE_TOO_LARGE: 'הקובץ גדול מדי.',
};

/** "400, 300 או 200": the package rates in use, as a person says them. */
function spokenRates(): string {
  const rates = SOS_HOURLY_RATE_OPTIONS.map((rate) => String(Number(rate)));
  const last = rates.at(-1) ?? '';
  return rates.length < 2 ? last : `${rates.slice(0, -1).join(', ')} או ${last}`;
}

/**
 * How an SOS call-out is billed, as the finance screen states it.
 *
 * Every clause is something the billing run does (DECISIONS.md section 1,
 * business-rules/sos-pricing.ts, server-core/billing-service.ts), and a test
 * holds it to that. It replaced a paragraph saying no document priced an SOS
 * and the run did not bill one, written before the rule was confirmed and left
 * standing after the code changed (QA finding M2).
 */
export const SOS_BILLING_EXPLANATION =
  'קריאות חירום שטופלו מחויבות בהרצה זו. ' +
  'התעריף נקרא מתנאי החוזה של הסניף שהיו בתוקף בעת פתיחת הקריאה, ואם אין — מהמסלול שהיה בתוקף ביום פתיחת הקריאה. ' +
  `התעריף (במסלולים: ${spokenRates()} ₪) הוא גם דמי הקריאה, הכוללים את שעת העבודה הראשונה, וגם המחיר של כל שעה נוספת — לפי הזמן בפועל, עד השנייה. ` +
  'הזמן נמדד מהגעת הטכנאי ועד יציאתו מהסניף; סגירת הקריאה היא פעולה מנהלית ואינה מחייבת. ' +
  'קריאה שנסגרה בלי חתימת יציאה אינה מחויבת לבד: היא ממתינה להחלטת הנהלה עם הזמנים שנרשמו. ' +
  'קריאה שלא נרשמה לה הגעה, או שאין לה תעריף, אינה מחויבת ומופיעה ברשימת הבעיות של ההרצה; קריאה שנסגרה מנהלית ללא ביצוע אינה מחויבת לעולם. ' +
  `הגעה אחרי יעד ${String(SOS_ARRIVAL_SLA_HOURS)} השעות מסומנת לידיעת ההנהלה בלבד: אין פיצוי ללקוח, והחיוב אינו משתנה.`;

/** Looks a label up without letting a missing one blank the screen. */
export function labelFor(labels: Readonly<Record<string, string>>, value: string): string {
  return labels[value] ?? value;
}
