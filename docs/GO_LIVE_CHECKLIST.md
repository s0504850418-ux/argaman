# ARGAMAN — רשימת המעבר לפרודקשן

מסמך תפעולי (כמו `OPERATIONS.md` ו-`RELEASE.md`), לא תיעוד קפוא. הוא לא מוסיף
כלל עסקי; הוא רק אומר בסדר מה נשאר עד פרודקשן, ומי עושה כל שלב. נכתב בסבב הלילה
של 2026-09-28, לפי `PRODUCTION_READINESS.md` (שני הפסוקים: "READY FOR STAGING:
YES", "READY FOR PRODUCTION: NO" — ארבע סיבות, כולן מחוץ למאגר), `docs/OPERATIONS.md`
ו-`docs/RELEASE.md`.

כל שורה: **לבעלים** (פעולה בלוח בקרה חיצוני — שום סוכן קוד לא יכול לבצע אותה) או
**קוד** (קיים במאגר, מוכן, ומחכה לסביבה). שום סוד לא מופיע כאן בערכו האמיתי.

---

## 0. לפני הכול: שער ה-Business/Design/Technical (MASTER_PLAN שלב 24)

- [ ] **לבעלים.** חתימה משולשת: המוצר מוכן עסקית, העיצוב הוחל (ראה
      `docs/DESIGN_HANDOFF.md`), והטכני מוכן (הפרק הזה). על הבעלים בלבד לחתום —
      אף מסמך כאן לא יכול להחליט זאת בשבילו.
- [ ] **לבעלים.** סקירה משפטית/פרטיות (MASTER_PLAN שלב 22). לא בוצעה ואין לה
      פירוט במאגר; דורשת ייעוץ מחוץ לקוד.

## 1. הפרויקט ב-Supabase

1. [ ] **לבעלים.** יצירת פרויקט Supabase שלישי, `argaman-production`
       (הפרדה מבנית מ-`argaman-dev` ו-`argaman-staging`, `PRE_IMPLEMENTATION_CHECKLIST.md`
       §3). **תוכנית Pro לפחות** — ב-Free אין גיבוי יומי נגיש בכלל
       (`docs/OPERATIONS.md` §2.2–§2.3).
2. [ ] **לבעלים.** החלטה על PITR (כ-$100 לחודש, מוסיף את Small compute)
       — אם אובדן יום עבודה שלם לא מתקבל (`docs/OPERATIONS.md` §2.2, §2.6.2).
3. [ ] **לבעלים.** החלטה מי מורשה לשחזר: מוצע — פרודקשן רק הבעלים, או מי
       שהבעלים מינה לפעולת שחזור אחת (`docs/OPERATIONS.md` §2.6.3). שחזור הוא
       תמיד פעולה ידנית, לעולם לא שלב בצנרת.
4. [ ] **לבעלים.** גיבוי לתיקיית ה-Storage (תמונות קריאה, קבצי ייבוא) — גיבוי
       המסד לא כולל אותה (`docs/OPERATIONS.md` §2.3). להחליט על מנגנון (עותק
       מתוזמן לאחסון חיצוני).
5. [ ] **קוד, לא בוצע כאן.** תרגיל השחזור *של הפלטפורמה* (שחזור גיבוי אמיתי של
       Supabase) לא רץ אף פעם — בלתי אפשרי היום כי Staging בתוכנית Free, ודורש
       ההחלטה בסעיף 2 קודם (`docs/OPERATIONS.md` §2.5, הרשימה "התרגיל של
       הפלטפורמה"). **יש לרוץ אותו לפני שהבעלים חותם על סעיף 0**, על Staging
       (בתוכנית זמנית בתשלום) או על פרודקשן עצמה לפני שיש בה לקוחות.
6. [ ] **קוד.** תרגיל השחזור הלוגי (`restore-drill.yml`) רץ כבר על Staging
       ועבר (47.8 שניות, דוח `argaman-release-gates-2026-09-27.md` §3). מריצים
       אותו גם מול Production אחרי שהיא קיימת, לפני שיש בה נתונים אמיתיים.
7. [ ] **לבעלים.** רישום ה-Auth: תוקף טוקן, סבב refresh, מגבלות — כרגע מוגדרים
       ידנית ב-Staging (`STAGING_RUNBOOK.md` שלב 3); יש לחזור על אותם ערכים
       בפרויקט הפרודקשן (`docs/PRODUCTION_READINESS.md` §8).

## 2. ה-Secrets וה-Variables — GitHub

| שם | סוג | איפה מגדירים | ערך לדוגמה (לא אמיתי) |
|---|---|---|---|
| `VERCEL_PRODUCTION_ORG_ID` | Secret | GitHub → Settings → Environments → `production` | `team_AbCdEfGhIjKlMnOpQr` |
| `VERCEL_PRODUCTION_PROJECT_ID` | Secret | כמו לעיל | `prj_AbCdEfGhIjKlMnOpQrStUv` |
| `VERCEL_PRODUCTION_TOKEN` | Secret | כמו לעיל (טוקן Vercel של הפרויקט הזה בלבד) | `vercel_prod_token_do_not_reuse_staging` |
| `PRODUCTION_SUPABASE_URL` | Secret | כמו לעיל | `https://abcdefghijklmnop.supabase.co` |
| `PRODUCTION_SUPABASE_ANON_KEY` | Secret | כמו לעיל — **חייב להיות מפתח publishable/anon, לא service_role** (ה-workflow בודק את זה) | `sb_publishable_examplevalue0000` |
| `PRODUCTION_API_BASE_URL` | Secret | כמו לעיל — חייב להיות `PRODUCTION_SUPABASE_URL` + `/functions/v1/api` בדיוק | `https://abcdefghijklmnop.supabase.co/functions/v1/api` |
| `SUPABASE_PRODUCTION_PROJECT_REF` | Secret | כמו לעיל | `abcdefghijklmnop` |
| `SUPABASE_PRODUCTION_DB_PASSWORD` | Secret | כמו לעיל | `<סיסמת מסד ארוכה, נוצרת ביצירת הפרויקט>` |
| `SUPABASE_PRODUCTION_ACCESS_TOKEN` | Secret | כמו לעיל (טוקן גישה אישי, מומלץ מוגבל לפרויקט) | `sbp_examplevalue00000000000000000000` |
| `SUPABASE_PRODUCTION_POOLER_HOST` | **Variable** (לא סוד — שם מארח) | GitHub → Settings → Environments → `production` → Variables | `aws-0-eu-central-1.pooler.supabase.com` |

כל השורות למעלה נבדקות בפועל בתוך `deploy-production.yml` לפני שהמסד נוגע —
כל אחת חסרה עוצרת את ההרצה בשלב שנקרא לה, לפני שלב הבא (ראו הקובץ, השלבים
"Check the Vercel project is pinned…", "Check Vercel's variables agree…",
"Link the Production project", "Stamp the release").

**לבעלים, לפני שכל אלה קיימים:** ליצור את סביבת ה-GitHub `production`
(Settings → Environments → New environment → `production`), ולסמן **Required
reviewers** עם לפחות אדם אחד (הבעלים עצמו, אם אין עוד מישהו) — זה השער הידני
ש-`deploy-production.yml` תלוי בו (הערה בראש הקובץ, שער 3).

## 3. Secrets — Supabase Edge Functions (הפרויקט `argaman-production`)

| שם | חובה? | ערך לדוגמה | הערה |
|---|---|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | קיים אוטומטית מהפלטפורמה | — | לעולם לא בקוד, לעולם לא ב-`NEXT_PUBLIC_*`/`EXPO_PUBLIC_*` |
| `ARGAMAN_ENV` | נקבע ע"י ה-workflow | `production` | שלב "Stamp the release" |
| `ARGAMAN_RELEASE` | נקבע ע"י ה-workflow | `v1.4.0` | תג הגרסה שנפרסה |
| `ARGAMAN_DB_POOLER_HOST` | נקבע ע"י ה-workflow מה-Variable לעיל | `aws-0-eu-central-1.pooler.supabase.com` | בלעדיו — חיבור ישיר, עלול לגמור את מגבלת החיבורים (`PERFORMANCE.md` §2) |
| `SENTRY_DSN` | **לבעלים לפני ההשקה** | `https://examplekey@o0.ingest.sentry.io/0` | בלעדיו: כשלים נרשמים ולא מדווחים (`docs/OPERATIONS.md` §4.3 סעיף 1 — הפריט החשוב ביותר שחסר) |
| `ARGAMAN_AUTH_REDIRECT_URL` | **לבעלים** (אחרי שיש דומיין) | `https://admin.argaman.co.il/auth/confirm` | בלי זה Supabase משתמש ב-Site URL של הפרויקט |
| `ALLOWED_ORIGIN` | **להשאיר ריק בכוונה** | — | ראו `docs/OPERATIONS.md` §3.1 — שום דפדפן לא קורא מה-API הזה ישירות |
| `NOTIFICATION_DELIVERY_MODE` | **להשאיר ריק, או `live`** | `live` | `sink` בפרודקשן נחסם בקוד מ-2026-09-28 (`assertLiveDeliveryInProduction`) — הפעולה תיכשל בעלייה במקום לשקוט |
| `ARGAMAN_MFA_REQUIRED_ROLES` | **מומלץ לא להגדיר בכלל** | — | ברירת המחדל כשלא מוגדר: פרודקשן מחייבת `owner_admin` להירשם, כל סביבה אחרת לא (`packages/server-core/src/mfa.ts`) — זה בדיוק הרצוי; הגדרה מפורשת רק תסבך |
| אישורי WhatsApp/SMS/דוא"ל/Push | **לבעלים, רק כשיש אישורים** | — | אף אחד מהם לא קיים היום; המערכת עובדת גם בלעדיהם (in-app בלבד) |
| `argaman_monitor_key` (Vault, לא Secret רגיל) | קיים ממיגרציה | — | לקריאה חד-פעמית ל-SQL editor, להדביק במוניטור החיצוני (סעיף 5) |

## 4. Vercel (הווב)

1. [ ] **לבעלים.** פרויקט Vercel נפרד לפרודקשן (לא הפרויקט של Staging).
       `VERCEL_PRODUCTION_PROJECT_ID` שונה מ-`VERCEL_PROJECT_ID` — ה-workflow
       מסרב אם הם זהים.
2. [ ] **לבעלים.** בתוך הפרויקט הזה, סביבת ה-Production של Vercel: להגדיר
       `NEXT_PUBLIC_ARGAMAN_ENV=production`, `NEXT_PUBLIC_SUPABASE_URL`,
       `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_API_BASE_URL` — **זהים
       בדיוק** לערכי סעיף 2 (ה-workflow משווה ומסרב אם הם שונים).
3. [ ] **לבעלים.** דומיין: `admin.argaman.co.il` (ואם רוצים, `app.argaman.co.il`
       לפורטל) מוצמד לפרויקט הזה. עד אז — כתובת ה-`.vercel.app` שברירת המחדל
       נותנת עובדת, רק לא סופית.

## 5. ניטור והתראות (הפער התפעולי הגדול ביותר, `docs/PRODUCTION_READINESS.md` §11.4)

1. [ ] **לבעלים.** פתיחת חשבון Sentry, פרויקט לווב ופרויקט לטלפון; `SENTRY_DSN`
       לסעיף 3 למעלה.
2. [ ] **לבעלים.** מוניטור חיצוני (Better Stack / UptimeRobot וכו') שקורא כל 5
       דקות ל-`https://<ref>.supabase.co/functions/v1/api/health/deep` עם
       הכותרת `Authorization: Bearer <argaman_monitor_key>`, ומתריע לטלפון
       הבעלים על תשובה שאינה 200 (`docs/OPERATIONS.md` §4.4).
3. [ ] **לבעלים.** מוניטור שני, פשוט, על `GET /health` (בלי מפתח) ועל
       `/login` בווב — לחיות בסיסית.
4. [ ] **לבעלים.** התראות פלטפורמה של Supabase עצמה (CPU, דיסק, מספר חיבורים)
       — מוגדר בלוח הבקרה של הפרויקט.

## 6. אפליקציית הטלפון (Expo/EAS) — `docs/RELEASE.md` §3

1. [ ] **לבעלים.** חשבון Expo בארגון `argaman-il`; `eas init` בתוך
       `apps/mobile-app` (כותב את `extra.eas.projectId` ל-`app.json`, מחייב
       קומיט).
2. [ ] **לבעלים.** ארבע משתני EAS Environment על סביבת `production`:
       `EXPO_PUBLIC_ARGAMAN_ENV=production`, `EXPO_PUBLIC_SUPABASE_URL`,
       `EXPO_PUBLIC_SUPABASE_ANON_KEY`, `EXPO_PUBLIC_API_BASE_URL` — כולם ל-
       פרויקט הפרודקשן, לא ל-Staging.
3. [ ] **לבעלים.** חשבון Apple Developer + רשומה ב-App Store Connect;
       Google Play Console + מפתח העלאה, **ולאשר ש-Play App Signing מופעל
       לפני ההעלאה הראשונה** — בלעדיו, אובדן ה-upload keystore = לא ניתן
       לעדכן את האפליקציה לעולם (`docs/RELEASE.md` §3.2).
4. [ ] **לבעלים.** מפתח APNs (ל-push של iOS).
5. [ ] **לבעלים.** אייפון ואנדרואיד פיזיים — לזרימות Maestro ולבדיקת מצב
       Airplane, שסימולטור לא יכול לבדוק אמת.
6. [ ] **לבעלים.** להגביל את מפתח ה-Firebase של אנדרואיד
       (`apps/mobile-app/google-services.json`) ב-Google Cloud לפי שם החבילה
       — הוא ציבורי מטבעו (בכל APK), ההגבלה היא ברמת השימוש בו.
7. [ ] **קוד, מוכן.** `eas.json` עם שלושת הפרופילים, זרימת Maestro,
       `app.json` עם ה-scaffolding — קיימים; מחכים לסעיפים 1–2.

## 7. סדר ההרצה בפועל, ביום ההשקה (`docs/RELEASE.md` §3.3)

1. [ ] Merge ל-`staging`; ה-pipeline פורס את השרת ומריץ את חבורת ה-E2E.
2. [ ] קידום `expo.version` ומספרי הבנייה בשני הפלטפורמות ב-`app.json`.
3. [ ] `eas build --profile preview --platform all`; בדיקה על מכשיר, כולל
       זרימת ה-offline (חוט אווירי אמיתי, לא סימולטור).
4. [ ] הבעלים סוקר את הבנייה ב-TestFlight / Play internal testing.
5. [ ] תיוג גרסה (`vX.Y.Z`).
6. [ ] הפעלת `deploy-production.yml` (workflow_dispatch, מקלידים
       `DEPLOY-PRODUCTION`, אישור הסביבה) — **השרת נפרס לפני האפליקציות, לעולם
       לא אחריהן.**
7. [ ] `eas build --profile production --platform all`, ואז `eas submit`.
8. [ ] שחרור מדורג: 10% ב-Play, phased release באפל סטור — לא שחרור מלא.
9. [ ] מעקב Sentry על הגרסה החדשה 48 שעות לפני הרחבה.

## 8. מה בקוד כבר עומד מוכן ומאומת (verify, לא הבטחות)

- [x] `deploy-production.yml` קיים, `workflow_dispatch` בלבד, שער סביבה +
      ניסוח אישור, ומ-tag בלבד — נבדק הלילה (2026-09-28) שהוא לא יכול לרוץ
      מעצמו ושכל שלב חוסם את הבא בלעדיו.
- [x] `tests/unit/api-compatibility.test.ts` ירוק — אף נתיב/קוד שגיאה לא הוסר.
- [x] כל מיגרציה מ-`20260927300000` יש לה down-script (`docs/RELEASE.md` §3.8);
      הסבב הזה לא הוסיף מיגרציה חדשה.
- [x] `ARGAMAN_MFA_REQUIRED_ROLES` — ברירת המחדל (ללא הגדרה) כבר נכונה:
      פרודקשן מחייבת, כל סביבה אחרת לא.
- [x] `NOTIFICATION_DELIVERY_MODE=sink` בפרודקשן נחסם בקוד מ-2026-09-28.
