# קטלוג רכיבי ממשק — מסמך מסירה לעיצוב

מסמך זה הוא חלק מ־`docs/DESIGN_HANDOFF.md` (סעיף 3): כל רכיב מיוצא מקובץ הרכיבים
המשותפים של הווב, וממקבילותיו בטלפון — ה-props שלו, איפה הוא בשימוש בפועל
(עם ספירה), ווריאנטים ידועים. בסוף המסמך — חוסר-העקביות שנמצא, שזה החלק
שהכי חשוב לבעלים.

המסמך נבנה בסריקה סטטית של הקוד (`grep`/קריאת קבצים וספירת מופעים בסקריפט),
לא בהרצת האפליקציה. ספירות השימוש הן מספר מופעי JSX בפועל (`<שם-הרכיב`),
לא רק ייבוא — לפי כל הקוד תחת `apps/admin-web/src` ו-`apps/mobile-app/src`
(כולל `packages/mobile-core` בשביל הרכיבים המוגדרים בו).

---

## חלק א׳ — שכבת הרכיבים של הווב

**קובץ:** [`apps/admin-web/src/components/ui.tsx`](../../apps/admin-web/src/components/ui.tsx)

כפי שהערת הכותרת של הקובץ עצמו אומרת: זה "כל האוצר החזותי של ממשק הניהול,
בקובץ אחד" — כל מסך כתוב במונחי הרכיבים האלה, ואף מסך לא כותב מחלקת Tailwind
משל עצמו (עד כמה שנמצא בסעיף ג׳ למטה). כל הקובץ הוא Server Component; שום
`use client`, שום state — כיוון וריווח לוגיים (`ms-`, `me-`, `text-start`)
בשביל RTL אמיתי. 38 רכיבי React מיוצאים, ועוד 4 טיפוסים/ממשקים (`Tone`,
`Column<T>`, `FilterOption`, `TimelineEntry`).

### מבנה עמוד

**`PageHeader`** — [ui.tsx:35](../../apps/admin-web/src/components/ui.tsx#L35)
Props: `title: string`, `description?: string`, `backHref?: string`, `backLabel?: string` (ברירת מחדל "חזרה"), `actions?: ReactNode`.
שימוש: **92 מופעים ב-61 קבצים** — כמעט כל מסך בממשק. לדוגמה: `app/(app)/dashboard/page.tsx`, `app/(app)/tickets/page.tsx`, `app/portal/page.tsx`.
וריאנטים: אין prop של variant; קישור החזרה מוצג רק אם `backHref` הוגדר.

**`Section`** — [ui.tsx:66](../../apps/admin-web/src/components/ui.tsx#L66)
Props: `title?: string`, `description?: string`, `children: ReactNode`, `actions?: ReactNode`.
שימוש: **154 מופעים ב-57 קבצים** (ועוד 2 מופעים פנימיים בתוך `LoadingState`). הרכיב הנפוץ ביותר לחלוקת עמוד לחלקים.

**`Card`** — [ui.tsx:93](../../apps/admin-web/src/components/ui.tsx#L93)
Props: `children: ReactNode` בלבד — אין variant, אין tone, אין padding חלופי.
שימוש: **71 מופעים ב-39 קבצים** (ועוד 2 שימושים פנימיים בתוך `LoadingState`).

**`CardGrid`** — [ui.tsx:101](../../apps/admin-web/src/components/ui.tsx#L101)
Props: `children: ReactNode`. עוטף ברשת `sm:grid-cols-2 lg:grid-cols-3`.
שימוש: **18 מופעים ב-10 קבצים** — עמודי לוח-מחוונים בעיקר (`dashboard`, `crm`, `finance`, `crm/import/[id]`).

**`Stat`** — [ui.tsx:111](../../apps/admin-web/src/components/ui.tsx#L111)
Props: `label: string`, `value: string`, `hint?: string`, `href?: string`, `tone?: 'neutral' | 'danger'` (ברירת מחדל `'neutral'`). כשיש `href` הרכיב כולו קישור.
שימוש: **58 מופעים ב-9 קבצים** — מרוכז מאוד: `dashboard/page.tsx` (22 מופעים!), `crm/import/[id]/page.tsx` (16), `crm/page.tsx` ו-`finance/page.tsx` (6 כל אחד).
וריאנטים: `tone="danger"` שמור, לפי התיעוד בקוד, "לאריח אחד שצריך להיראות לפני כל דבר אחר במסך — קריאת חירום פתוחה — ולא לשום דבר שהוא רק גדול."

**`LoadingState`** — [ui.tsx:176](../../apps/admin-web/src/components/ui.tsx#L176)
Props: אין (רכיב ללא פרמטרים).
שימוש: **2 מופעים ב-2 קבצים** — `app/(app)/loading.tsx` ו-`app/portal/loading.tsx`, כלומר בדיוק פעם אחת לכל קבוצת מסכים (מוצג אוטומטית ע"י Next בזמן טעינת דף).

### ערכים

**`Field`** — [ui.tsx:210](../../apps/admin-web/src/components/ui.tsx#L210)
Props: `label: string`, `value: ReactNode`. "שדה-תצוגה" (label+value), לא שדה טופס.
שימוש: **172 מופעים ב-25 קבצים** — הרכיב השני-הכי-נפוץ בקובץ. לדוגמה: `sos/[id]/page.tsx` (17), `customers/[siteId]/page.tsx` (14), `crm/leads/[id]/page.tsx` (9).

**`FieldGrid`** — [ui.tsx:219](../../apps/admin-web/src/components/ui.tsx#L219)
Props: `children: ReactNode`. עוטף ב-`grid grid-cols-2 sm:grid-cols-3`.
שימוש: **30 מופעים ב-25 קבצים** — כלומר בפועל כמעט תמיד מופע יחיד למסך, עוטף כמה `Field`.

**`Tone`** (טיפוס, לא רכיב) — [ui.tsx:223](../../apps/admin-web/src/components/ui.tsx#L223)
`'neutral' | 'positive' | 'warning' | 'danger' | 'info'` — חמשת הצבעים הסמנטיים שכל המערכת מדברת בהם, ממופים ל-Tailwind ב-`TONE_CLASSES` (שורה 225).

**`Badge`** — [ui.tsx:233](../../apps/admin-web/src/components/ui.tsx#L233)
Props: `label: string`, `tone?: Tone` (ברירת מחדל `'neutral'`).
שימוש: **65 מופעים ב-28 קבצים** (כולל שימוש פנימי אחד בתוך `StatusBadge`).
וריאנטים: 5 הטונים של `Tone`.

**`StatusBadge`** — [ui.tsx:292](../../apps/admin-web/src/components/ui.tsx#L292)
Props: `status: string`, `label: string`. עוטף `Badge` ומחפש את הטון ב-`STATUS_TONES` (מפה קשיחה של כ-35 מצבי סטטוס → טון, שורה 250) — ברירת מחדל `'neutral'` לסטטוס לא-מוכר.
שימוש: **49 מופעים ב-35 קבצים** — הדרך הרשמית להציג כל שדה `status` בממשק.

### טבלאות

**`Column<T>`** (ממשק, לא רכיב) — [ui.tsx:300](../../apps/admin-web/src/components/ui.tsx#L300)
`{ header: string; cell: (row: T) => ReactNode; numeric?: boolean }` — הגדרת עמודה המשמשת גם את `DataTable` וגם את `StackedList`, כדי ששתי התצוגות (טבלה/כרטיסים) לא "יגידו" דברים שונים על שורה.

**`DataTable<T>`** — [ui.tsx:307](../../apps/admin-web/src/components/ui.tsx#L307)
Props: `columns: readonly Column<T>[]`, `rows: readonly T[]`, `rowKey: (row: T) => string`, `empty: string`.
שימוש: **77 מופעים ב-51 קבצים** — הרכיב המרכזי לכל רשימה בממשק.
וריאנטים: `column.numeric` מיישר תא לימין-מספרי (`tabular-nums`); ריק → `EmptyState` אוטומטי.

**`EmptyState`** — [ui.tsx:354](../../apps/admin-web/src/components/ui.tsx#L354)
Props: `label: string`.
שימוש: **5 מופעים ב-3 קבצים** — אבל זה מספר מטעה: הוא נקרא באופן פנימי (לא נספר כ"שימוש ישיר") מתוך `DataTable`, `StackedList` ו-`Timeline` בכל פעם שהרשימה ריקה; שימוש ישיר-במסך יש רק ב-`portal/notifications/page.tsx` וב-`dashboard/page.tsx`.

**`RowLink`** — [ui.tsx:362](../../apps/admin-web/src/components/ui.tsx#L362)
Props: `href: string`, `label: string`.
שימוש: **87 מופעים ב-43 קבצים** (ועוד שימוש פנימי אחד בתוך `CancelLink`) — התא הראשי הטיפוסי בכל שורת טבלה.

**`CancelLink`** — [ui.tsx:375](../../apps/admin-web/src/components/ui.tsx#L375)
Props: `href: string` בלבד — התווית ("ביטול") קבועה בתוך הרכיב, לא ניתנת להזרקה.
שימוש: **13 מופעים ב-12 קבצים**. **הערה חיובית:** זו דוגמה למחרוזת שרוכזה נכון (בהשוואה לממצא בחלק ג׳ למטה).

**`StackedList<T>`** — [ui.tsx:392](../../apps/admin-web/src/components/ui.tsx#L392)
Props: `rows: readonly T[]`, `rowKey`, `title: (row: T) => ReactNode`, `lines: readonly Column<T>[]`, `badge?: (row: T) => ReactNode`, `empty: string`. "התצוגה לנייד" של `DataTable` — כרטיס לכל שורה.
שימוש: **2 מופעים ב-2 קבצים** בלבד — `(app)/tickets/page.tsx` ו-`(app)/scheduling/page.tsx`. מרשים ביחס לתיעוד הפנימי שמתאר את הצורך בו כרוחבי-על, אבל בפועל אומץ בשני מסכים בלבד; שאר המסכים מסתמכים על `overflow-x-auto` הפשוט שמובנה בתוך `DataTable`.

**`ResponsiveList`** — [ui.tsx:447](../../apps/admin-web/src/components/ui.tsx#L447)
Props: `stacked: ReactNode`, `table: ReactNode` — מציג את שניהם ומחליף ב-CSS (`md:hidden`) כי אין client bundle למדוד ברוחב מסך.
שימוש: **2 מופעים ב-2 קבצים** — תמיד יחד עם `StackedList` (ראו לעיל).

### פרוזה לצד תוכן

**`Note`** — [ui.tsx:461](../../apps/admin-web/src/components/ui.tsx#L461)
Props: `children: ReactNode`.
שימוש: **42 מופעים ב-26 קבצים**.

**`LinkButton`** — [ui.tsx:470](../../apps/admin-web/src/components/ui.tsx#L470)
Props: `href: string`, `label: string`, `tone?: 'primary' | 'danger'` (ברירת מחדל `'primary'`).
שימוש: **21 מופעים ב-19 קבצים** — ניווט שנראה כמו פעולה.

**`PhotoGrid`** — [ui.tsx:500](../../apps/admin-web/src/components/ui.tsx#L500)
Props: `photos: readonly { id: string; url: string; label: string }[]`. `<img>` רגיל בכוונה — לא `next/image` — כי המקור הוא Signed URL זמני שאסור למטמן.
שימוש: **1 מופע, קובץ אחד**: `app/portal/tickets/[id]/page.tsx`. רכיב מיוצא בשימוש נדיר-ביותר.

### מסננים

**`FilterOption`** (ממשק) — [ui.tsx:523](../../apps/admin-web/src/components/ui.tsx#L523)
`{ href: string; label: string; active: boolean }`.

**`FilterTabs`** — [ui.tsx:529](../../apps/admin-web/src/components/ui.tsx#L529)
Props: `options: readonly FilterOption[]`.
שימוש: **25 מופעים ב-16 קבצים** — פעם אחת לרוב בראש כל מסך-רשימה (`tickets`, `sos`, `quotes`, `crm/leads` וכו').

### טפסים

**`FormCard`** — [ui.tsx:556](../../apps/admin-web/src/components/ui.tsx#L556)
Props: `title: string`, `description?: string`, `action: (formData: FormData) => Promise<void>`, `children: ReactNode`.
שימוש: **72 מופעים ב-38 קבצים**.

**`TextField`** — [ui.tsx:581](../../apps/admin-web/src/components/ui.tsx#L581)
Props: `name: string`, `label: string`, `type?: 'text' | 'date' | 'number' | 'email' | 'search'` (ברירת מחדל `'text'`), `required?: boolean` (`false`), `defaultValue?: string`, `placeholder?: string`, `hint?: string`.
שימוש: **95 מופעים ב-28 קבצים** — שדה הטופס הנפוץ ביותר.

**`TextAreaField`** — [ui.tsx:616](../../apps/admin-web/src/components/ui.tsx#L616)
Props: `name`, `label`, `required?: boolean` (`false`), `rows?: number` (`3`), `defaultValue?: string`.
שימוש: **46 מופעים ב-25 קבצים**.

**`SelectField`** — [ui.tsx:643](../../apps/admin-web/src/components/ui.tsx#L643)
Props: `name`, `label`, `options: readonly { value: string; label: string }[]`, `defaultValue?: string`, `required?: boolean` (`false`). מוגדר עם `aria-label` נפרד מהתווית העוטפת — הערה בקוד מסבירה שבלעדיו הדפדפן "בולע" את התווית לתוך שם ה-select.
שימוש: **59 מופעים ב-28 קבצים**.

**`ServiceAreaField`** — [ui.tsx:693](../../apps/admin-web/src/components/ui.tsx#L693)
Props: `name: string`, `label?: string` (ברירת מחדל `'אזור שירות'`), `areas: readonly string[]`, `current?: string | null`. מרכיב `SelectField` + `TextField` מוסתר, שנחשף רק כש-`"אזור חדש…"` נבחר — כל זה ב-CSS טהור (`group-has-[option[value=new-area]:checked]`), בלי שום קליינט.
שימוש: **5 מופעים ב-4 קבצים**.

**`CheckboxField`** — [ui.tsx:730](../../apps/admin-web/src/components/ui.tsx#L730)
Props: `name`, `value: string`, `label`, `defaultChecked?: boolean` (`false`).
שימוש: **17 מופעים ב-14 קבצים**.

**`HiddenField`** — [ui.tsx:749](../../apps/admin-web/src/components/ui.tsx#L749)
Props: `name: string`, `value: string`.
שימוש: **112 מופעים ב-35 קבצים** — הרכיב עם הכי הרבה מופעים בקובץ (טפסים מעבירים כמה ערכים נסתרים כל אחד).

**`SubmitButton`** — [ui.tsx:753](../../apps/admin-web/src/components/ui.tsx#L753)
Props: `label: string`, `tone?: 'primary' | 'danger'` (ברירת מחדל `'primary'`).
שימוש: **93 מופעים ב-42 קבצים**.
וריאנטים: שימו לב — זה prop בשם `tone` עם ערכים **שונים** מ-`Tone` (חלק "ערכים" למעלה): כאן רק `'primary' | 'danger'`, בלי `'warning'/'positive'/'info'`. גם `LinkButton` חולק את אותם שני ערכים. `QuickAction` (למטה) מוסיף שלישי (`'secondary'`). שלושה רכיבים, שלושה סטים חופפים-אך-לא-זהים של אותו שם prop.

### כשל

**`ErrorPanel`** — [ui.tsx:786](../../apps/admin-web/src/components/ui.tsx#L786)
Props: `error: unknown` — בודק בפנים אם זו `ApiClientError` ומציג `apiError.message` + `requestId`, או הודעה גנרית.
שימוש: **67 מופעים ב-58 קבצים**.

**`FormError`** — [ui.tsx:811](../../apps/admin-web/src/components/ui.tsx#L811)
Props: `code: string | undefined`. מחפש ב-`ERROR_LABELS` (`lib/labels.ts`); `undefined`/`''` → `null`.
שימוש: **38 מופעים ב-38 קבצים** — כלומר תמיד מופע יחיד למסך.

**`FormSuccess`** — [ui.tsx:822](../../apps/admin-web/src/components/ui.tsx#L822)
Props: `message: string | undefined`.
שימוש: **34 מופעים ב-33 קבצים**.

**`BlockedNotice`** — [ui.tsx:839](../../apps/admin-web/src/components/ui.tsx#L839)
Props: `title: string`, `detail: string`. ל"תחום שבכוונה לא בנוי".
שימוש: **7 מופעים ב-5 קבצים**.

### עבודה מהירה

**`QuickAction`** — [ui.tsx:870](../../apps/admin-web/src/components/ui.tsx#L870)
Props: `action: (formData: FormData) => Promise<void>`, `label: string`, `values?: Readonly<Record<string, string>>`, `tone?: 'primary' | 'secondary' | 'danger'` (ברירת מחדל **`'secondary'`** — שונה מברירת המחדל `'primary'` של `SubmitButton`/`LinkButton`).
שימוש: **10 מופעים ב-5 קבצים**.

**`ActionRow`** — [ui.tsx:901](../../apps/admin-web/src/components/ui.tsx#L901)
Props: `children: ReactNode`.
שימוש: **9 מופעים ב-5 קבצים**.

**`InlineForm`** — [ui.tsx:911](../../apps/admin-web/src/components/ui.tsx#L911)
Props: `action: (formData: FormData) => Promise<void>`, `children: ReactNode`.
שימוש: **3 מופעים, קובץ אחד בלבד**.

**`ContactAction`** — [ui.tsx:936](../../apps/admin-web/src/components/ui.tsx#L936)
Props: `href: string | null`, `label: string`. `null` ⇒ לא מוצג כלל.
שימוש: **3 מופעים, קובץ אחד בלבד**.

**`PhoneLink`** — [ui.tsx:957](../../apps/admin-web/src/components/ui.tsx#L957)
Props: `phone: string | null | undefined`. `tel:` עם כיוון `dir="ltr"` למספר עצמו בתוך מסך RTL.
שימוש: **6 מופעים ב-6 קבצים**.

**`DateTimeField`** — [ui.tsx:968](../../apps/admin-web/src/components/ui.tsx#L968)
Props: `name`, `label`, `defaultValue?: string`, `hint?: string`.
שימוש: **2 מופעים ב-2 קבצים**.

**`TimelineEntry`** (ממשק) — [ui.tsx:995](../../apps/admin-web/src/components/ui.tsx#L995)
`{ id: string; title: string; detail?: string | null; body?: string | null; at: string; who?: string | null }`.

**`Timeline`** — [ui.tsx:1011](../../apps/admin-web/src/components/ui.tsx#L1011)
Props: `entries: readonly TimelineEntry[]`.
שימוש: **1 מופע, קובץ אחד**: `app/(app)/crm/page.tsx`.

---

## חלק ב׳ — המקבילה בטלפון

בטלפון (Expo/React Native) אין קובץ אחד תואם 1:1, אלא **שתי שכבות**:

1. **`packages/mobile-core/src/ui.tsx`** — השכבה שבאמת מקבילה ל-`ui.tsx` של הווב:
   קובץ יסוד אחד, בלי `use client` כי אין דבר כזה ב-RN, בלי theme ובלי טוקנים —
   כך שכתובה בפירוש בהערת הכותרת שלו: **"לא מערכת עיצוב — אין theme, אין
   טוקנים ואין וריאנטים. אלה ארבע התוצאות שלכל מסך בשתי האפליקציות יש לקריאה
   מרוחקת."** כל טקסט מיושר לימין (RTL). 14 רכיבים מיוצאים. הוא נמצא ב-`packages/`
   ולא תחת `apps/mobile-app/src` — משום ש-`mobile-app` הוא האפליקציה היחידה
   שמשתמשת בו, אך הוא טכנית קובץ-חבילה משותפת, לא קובץ-אפליקציה.
2. **`apps/mobile-app/src/components/staff-ui.tsx`** — שכבה שנייה, דקה יותר,
   שממוקמת ממש תחת `apps/mobile-app/src` כמצוין, ובונה מעל השכבה הראשונה
   (מייבאת ממנה `Button`, `Card`, `Chip`, `ErrorPanel`, `Field`, `Loading`,
   `Note`, `SectionTitle`) עוד 8 רכיבי הרכבה למסכי-הבעלים והטפסים שלהם.

### ב.1 — `packages/mobile-core/src/ui.tsx`

**`Screen`** — [ui.tsx:16](../../packages/mobile-core/src/ui.tsx#L16)
Props: `children: ReactNode`. `View` עם `flex:1, padding:16, gap:12, backgroundColor:'#faf9fb'`.
שימוש: **0 מופעים בכל האפליקציה** — רכיב מיוצא ומתועד, **מעולם לא נקרא מ-JSX בפועל**. ראו ממצא מרכזי בחלק ג׳ למטה.

**`SectionTitle`** — [ui.tsx:20](../../packages/mobile-core/src/ui.tsx#L20)
Props: `children: ReactNode`.
שימוש: **60 מופעים ב-31 קבצים**.

**`Loading`** — [ui.tsx:24](../../packages/mobile-core/src/ui.tsx#L24)
Props: `label?: string` (ברירת מחדל `'טוען…'`). `ActivityIndicator` + טקסט.
שימוש: **37 מופעים ב-36 קבצים**.

**`Empty`** — [ui.tsx:33](../../packages/mobile-core/src/ui.tsx#L33)
Props: `label: string`.
שימוש: **19 מופעים ב-19 קבצים**.

**`ErrorPanel`** — [ui.tsx:48](../../packages/mobile-core/src/ui.tsx#L48)
Props: `message: string`, `reference?: string | null`, `onRetry?: (() => void) | undefined`. שם קובע — ראו הערה בחלק ג׳ על השם החופף ל-`ErrorPanel` של הווב, שהיא קומפוננטה שונה כליל.
שימוש: **62 מופעים ב-39 קבצים** (ועוד שימוש פנימי אחד בתוך `LoadMore`, ועוד שימוש פנימי אחד בתוך `PagedList`).

**`Button`** — [ui.tsx:68](../../packages/mobile-core/src/ui.tsx#L68)
Props: `label: string`, `onPress: () => void`, `disabled?: boolean` (`false`), `tone?: 'primary' | 'secondary' | 'danger'` (ברירת מחדל `'primary'`).
שימוש: **130 מופעים ב-59 קבצים** — כפתור-היסוד היחיד באפליקציית הטלפון (אין `LinkButton`/`QuickAction` נפרדים כמו בווב — `Button` משמש לכל השלושה).
וריאנטים: 3 הטונים (`TONE_STYLE`, שורה 277) — שימו לב שזה מסתדר בדיוק עם 3 הערכים של `QuickAction` בווב, אבל **לא** עם `SubmitButton`/`LinkButton` בווב (שיש להם רק 2).

**`Row`** — [ui.tsx:100](../../packages/mobile-core/src/ui.tsx#L100)
Props: `label: string`, `value: ReactNode`. "שדה-תצוגה" (label+value) — המקביל הישיר של `Field` בווב, אבל בשם אחר.
שימוש: **424 מופעים ב-56 קבצים** — הרכיב עם הכי הרבה מופעים מכל 52 הרכיבים בשני הקבצים המרכזיים.

**`Badge`** — [ui.tsx:110](../../packages/mobile-core/src/ui.tsx#L110)
Props: `label: string` **בלבד** — אין `tone`, אין וריאנט צבע כלשהו. תמיד סגול-בהיר אחד (`#ede9fe`/`#4c1d95`).
שימוש: **74 מופעים ב-51 קבצים**.
וריאנטים: **אין** — ראו ממצא מרכזי בחלק ג׳: זה שונה מהותית מ-`Badge`/`StatusBadge` בווב, שיש להם 5 טונים.

**`Note`** — [ui.tsx:126](../../packages/mobile-core/src/ui.tsx#L126)
Props: `children: ReactNode`.
שימוש: **96 מופעים ב-47 קבצים**.

**`Chip`** — [ui.tsx:136](../../packages/mobile-core/src/ui.tsx#L136)
Props: `label: string`, `active: boolean`, `onPress: () => void`, `disabled?: boolean` (`false`), `role?: 'radio' | 'button'` (ברירת מחדל `'radio'`).
שימוש: **109 מופעים ב-39 קבצים** — אין מקביל ישיר בווב (הווב פותר את אותו צורך עם `FilterTabs`, שהוא ניווט בין `href`-ים, ולא state).

**`Field`** — [ui.tsx:163](../../packages/mobile-core/src/ui.tsx#L163)
Props: `label: string`, `value: string`, `onChangeText: (next: string) => void`, `editable?: boolean` (`true`), `multiline?: boolean` (`false`), `maxLength?: number`, `placeholder?: string`, `keyboardType?: 'default' | 'email-address' | 'number-pad' | 'decimal-pad'`, `onSubmitEditing?: () => void`. **זה שדה-קלט** (input) — לא שדה-תצוגה, בניגוד ל-`Field` בווב שהוא label+value סטטי. אותו שם, שני מובנים הפוכים.
שימוש: **139 מופעים ב-38 קבצים**.

**`LoadMore<T>`** — [ui.tsx:210](../../packages/mobile-core/src/ui.tsx#L210)
Props: `state: PagedState<T>` (מ-`paging.ts`).
שימוש: **7 מופעים ב-7 קבצים** (ועוד שימוש פנימי אחד בתוך `PagedList`).

**`PagedList<T>`** — [ui.tsx:232](../../packages/mobile-core/src/ui.tsx#L232)
Props: `state: PagedState<T>`, `empty: string`, `notLoaded: string`, `children: (items: T[]) => ReactNode`.
שימוש: **14 מופעים ב-13 קבצים** — המקביל הפונקציונלי ל-`DataTable`+גלילה-אינסופית של הווב, אבל בהיקף קטן בהרבה (הווב: 77/51; כאן: 14/13). לא כל מסך-רשימה בטלפון עבר להיסטגרם הזה.

**`Card`** — [ui.tsx:264](../../packages/mobile-core/src/ui.tsx#L264)
Props: `children: ReactNode`, `onPress?: () => void`. הופך ל-`Pressable` אם `onPress` הוגדר.
שימוש: **138 מופעים ב-58 קבצים**.

### ב.2 — `apps/mobile-app/src/components/staff-ui.tsx`

**`Loaded<T>`** — [staff-ui.tsx:27](../../apps/mobile-app/src/components/staff-ui.tsx#L27)
Props: `state: AsyncState<T>` (מ-`@argaman/mobile-core`), `notFound: string`, `children: (data: T) => ReactNode`. עוטף Loading/Error/תוכן — "אף פעם לא מציג כלום".
שימוש: **21 מופעים ב-21 קבצים**.

**`OwnerOnly`** — [staff-ui.tsx:58](../../apps/mobile-app/src/components/staff-ui.tsx#L58)
Props: `children: ReactNode`. בודק `useSession()` ומציג `Note` חוסם אם לא `owner_admin`.
שימוש: **37 מופעים ב-37 קבצים**.

**`FormCard`** — [staff-ui.tsx:69](../../apps/mobile-app/src/components/staff-ui.tsx#L69)
Props: `title: string`, `description?: string`, `action: ActionState`, `submitLabel: string`, `onSubmit: () => void`, `disabled?: boolean` (`false`), `tone?: 'primary' | 'secondary' | 'danger'` (ברירת מחדל `'primary'`), `children?: ReactNode`.
שימוש: **71 מופעים ב-32 קבצים**.
הערה: אותו שם (`FormCard`) ואותו תפקיד בדיוק כמו `FormCard` של הווב (72 מופעים/38 קבצים) — שתי מימושים נפרדים ובלתי-תלויים, מוצדק כי הפלטפורמות שונות (HTML `<form>` מול state+`onPress`), אבל שווה לתעד כזוגיות מכוונת.

**`PickerOption`** (ממשק) — [staff-ui.tsx:107](../../apps/mobile-app/src/components/staff-ui.tsx#L107)
`{ value: string; label: string }`.

**`Picker`** — [staff-ui.tsx:119](../../apps/mobile-app/src/components/staff-ui.tsx#L119)
Props: `label: string`, `options: readonly PickerOption[]`, `value: string | null`, `onChange: (next: string | null) => void`, `emptyLabel?: string`, `disabled?: boolean` (`false`). מעבר מ-8 אפשרויות מוסיף שדה-חיפוש-מסנן ומגביל תצוגה ל-30.
שימוש: **30 מופעים ב-17 קבצים**.

**`FilterRow`** — [staff-ui.tsx:180](../../apps/mobile-app/src/components/staff-ui.tsx#L180)
Props: `children: ReactNode`.
שימוש: **54 מופעים ב-27 קבצים**.

**`LoadMore`, `PagedList`** — [staff-ui.tsx:185](../../apps/mobile-app/src/components/staff-ui.tsx#L185) — לא רכיבים חדשים; שורת `export { LoadMore, PagedList } from '@argaman/mobile-core'`, ייצוא-מחדש בלבד.

**`Tile`** — [staff-ui.tsx:193](../../apps/mobile-app/src/components/staff-ui.tsx#L193)
Props: `label: string`, `value: string`, `hint?: string`, `onPress?: () => void`, `danger?: boolean` (`false`). התיעוד בקוד קורא לו במפורש "כמו `Stat` בווב". הופך ל-`Pressable` אם `onPress` הוגדר.
שימוש: **38 מופעים ב-4 קבצים** — מרוכז מאוד (בניגוד ל-`Stat` בווב שגם הוא מרוכז אבל ב-9 קבצים).
וריאנטים: `danger` בוליאני, לא Tone מרובה-ערכים.

**`TileRow`** — [staff-ui.tsx:227](../../apps/mobile-app/src/components/staff-ui.tsx#L227)
Props: `children: ReactNode`.
שימוש: **12 מופעים ב-4 קבצים**.

**`Heading`** — [staff-ui.tsx:232](../../apps/mobile-app/src/components/staff-ui.tsx#L232)
Props: `title: string`, `description?: string`.
שימוש: **68 מופעים ב-25 קבצים**.

---

## חלק ג׳ — חוסר עקביות שנמצא

### 1. אותו דבר חזותי נבנה יותר מפעם אחת

**א. הממצא המשמעותי ביותר בכל המסמך: רכיב `Screen` שהוגדר ולא אומץ, וכל מסך
כתב את הרקע שלו ביד, בסטייה קלה.**

`Screen` ([`packages/mobile-core/src/ui.tsx:16`](../../packages/mobile-core/src/ui.tsx#L16))
מוגדר בדיוק בשביל זה — `flex:1, padding:16, gap:12, backgroundColor:'#faf9fb'` —
אבל **אף קובץ לא קורא לו** (0 מופעי `<Screen` בכל האפליקציה). במקום זה, **68
קבצי מסך שונים** מגדירים בעצמם, בתוך ה-`StyleSheet.create` המקומי שלהם, בלוק
זהה-כמעט:

```
content: { padding: 16, gap: 10, backgroundColor: '#faf9fb' }
```

דוגמאות ל-file:line (יש עוד כ-64):
[`apps/mobile-app/app/field/index.tsx:215`](../../apps/mobile-app/app/field/index.tsx#L215),
[`apps/mobile-app/app/field/catalog.tsx:50`](../../apps/mobile-app/app/field/catalog.tsx#L50),
[`apps/mobile-app/app/mfa.tsx:126`](../../apps/mobile-app/app/mfa.tsx#L126),
[`apps/mobile-app/app/portal/approvals/index.tsx:144`](../../apps/mobile-app/app/portal/approvals/index.tsx#L144),
[`apps/mobile-app/app/portal/finance/index.tsx:113`](../../apps/mobile-app/app/portal/finance/index.tsx#L113).

השם של המפתח עצמו אינו אחיד (`content` ב-61 קבצים, `screen` ב-4, `container`
ב-2, `list` באחד) — כל מפתח, ולכן כל קובץ, "המציא" את זה בעצמו. ויותר מזה: **65
מתוך 68 הקבצים כתבו `gap: 10`, אחד כתב `gap: 8`, ואף אחד לא כתב `gap: 12`** —
כלומר גם הערך שבו התכוונו לחזור על `Screen` סוטה ממנו. אם `Screen` היה בשימוש,
שינוי רקע אחד ב-`ui.tsx` היה עובר לכל מסך; כרגע הוא חייב מעבר על 68 קבצים.

**ב. חסר: אין ל-`Badge` בטלפון וריאנט-צבע כלשהו — למרות שהמושג ("צבע לפי
דחיפות סטטוס") קיים וממומש בווב.**

בווב, `StatusBadge` ([`apps/admin-web/src/components/ui.tsx:292`](../../apps/admin-web/src/components/ui.tsx#L292))
ממפה כ-35 ערכי סטטוס ל-5 טונים דרך `STATUS_TONES`
([`ui.tsx:250`](../../apps/admin-web/src/components/ui.tsx#L250)) — קריאת
חירום שהוסלמה אדומה, קריאה שהושלמה ירוקה. בטלפון, `Badge`
([`packages/mobile-core/src/ui.tsx:110`](../../packages/mobile-core/src/ui.tsx#L110))
מקבל `label` בלבד — **אין** `tone`, ואין שום מיפוי צבע-לפי-סטטוס מקביל בשום
מקום אחר בקוד הטלפון (נבדק: אין קובץ שמגדיר מיפוי סטטוס→צבע נוסף). כלומר
בטלפון — כולל במסך השטח, שבו טכנאי אמור להבחין מהר בין קריאת חירום שהוסלמה
לבין קריאה רגילה שנפתחה — כל התגים נראים זהה, בעוד שבווב הם צבועים לפי דחיפות.
זו לא כפילות אלא פער: הרעיון החזותי קיים במקום אחד ולא הועבר לשני.

**ג. מיפוי-טון מקומי-שני, שלא עבר דרך `STATUS_TONES` המרכזי (בווב).**

[`apps/admin-web/src/app/(app)/sos/[id]/page.tsx:330-335`](<../../apps/admin-web/src/app/(app)/sos/[id]/page.tsx#L330>):

```tsx
<Badge
  label={SOS_BILLING_STATUS_LABELS[call.billing_status] ?? call.billing_status}
  tone={call.billing_status === 'awaiting_management_decision' ? 'warning' : 'neutral'}
/>
```

זו החלטת-טון-לפי-סטטוס נכתבת ביד, מקומית, במקום הרחבה של `STATUS_TONES`
המרכזי (שכבר מכיל `'pending_manual_approval': 'warning'` — מצב דומה
מבחינה עסקית). לא כפילות של קובץ שלם, אבל כן כפילות של ה*רעיון* "סטטוס
קובע טון", שממומש פעמיים בשני מקומות שונים בקובץ הרכיבים ומחוצה לו.

### 2. צבעים או מרווחים קשיחים שעוקפים את המקום המרכזי

**בווב — נקי במידה בולטת.** אין אפילו hex אחד (`#RRGGBB`) בכל `apps/admin-web/src`
— לא בתוך `ui.tsx` ולא מחוצה לו; כל צבע עובר דרך מחלקות Tailwind סמנטיות
(`bg-red-700`, `text-violet-700` וכו'). ערכי-Tailwind-שרירותיים בסוגריים
מרובעים (`[...]`) נמצאו רק **3 פעמים בסך הכול בכל הקוד**: 2 מהם בתוך `ui.tsx`
עצמו (שורות 423, 719 — המקום שבו זה מוצדק), והשלישי מחוץ לקובץ המרכזי:

[`apps/admin-web/src/app/(app)/scheduling/[visitId]/page.tsx:476`](<../../apps/admin-web/src/app/(app)/scheduling/[visitId]/page.tsx#L476>):
```tsx
className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_12rem_minmax(0,1fr)] sm:items-end"
```
רשת שלוש-עמודות חד-פעמית לשורת סעיף-צ'קליסט, שלא קיימת כרכיב משותף (אין
"`ChecklistRow`" ב-`ui.tsx`) — ממצא יחיד, לא דפוס חוזר.

**בטלפון — משמעותי בהיקפו: 101 מופעי hex גולמי בקוד `apps/mobile-app`,
מחוץ לכל קובץ-טוקנים (כזה לא קיים).** הצבעים ב-`mobile-core/ui.tsx` עצמם הם
כבר ליטרלים בתוך `StyleSheet.create` (לא ייצוא של קבועים בשם), כך שאין מאיפה
"לייבא" צבע — כל קובץ שרוצה את הרקע/הגבול/הטקסט של המערכת חוזר וכותב את אותו
hex בעצמו. הפירוט לפי ערך (מעבר ל-68 המופעים של `#faf9fb` שתועדו בסעיף 1א
למעלה): `#ffffff` (6), `#166534` (5), `#d8d3e0` (4), `#7f1d1d` (3), ועוד כ-10
ערכים ב-1–2 מופעים כל אחד. שילוב הסעיפים 1א ו-2: **101 הופעות hex, מהן 68
זהות בדיוק לצבע רקע יחיד** — זה בדיוק מה שקובץ טוקנים-משותף (אפילו קובץ קבועים
פשוט, לא מערכת עיצוב מלאה) נועד למנוע.

### 3. מחרוזות עבריות כפולות

יש ל-`apps/admin-web/src/lib/labels.ts` תפקיד רחב מ"הודעות שגיאה" בלבד —
הוא מרכז גם את כל תוויות ה-enum (סטטוסים, תפקידים, פעולות ביקורת) כ-`Record<Enum,
string>` שמכריח תרגום בזמן קומפילציה. **אבל אין מקביל לכיתובי-ממשק רגילים**
(תוויות כפתור/פעולה) — אלה מוזרקים כליטרל ל-prop `label`/`submitLabel` בכל
קריאה, בנפרד. שתי מילים נבדקו לדוגמה ושתיהן חוזרות על עצמן זהה, בשתי הפלטפורמות:

**"שמירה"** (Save) — **24 מופעים קשיחים ב-19 קבצים** (14/10 בווב + 10/9
בטלפון), כולם ליטרל מדויק, אף אחד לא ממקור משותף:
- [`apps/admin-web/src/components/ticket-catalog-section.tsx:128`](../../apps/admin-web/src/components/ticket-catalog-section.tsx#L128) — `<SubmitButton label="שמירה" />`
- [`apps/admin-web/src/app/(app)/employees/page.tsx:209`](<../../apps/admin-web/src/app/(app)/employees/page.tsx#L209>) — `<SubmitButton label="שמירה" />`
- [`apps/admin-web/src/app/(app)/maintenance-catalog/page.tsx:236,263,283,365`](<../../apps/admin-web/src/app/(app)/maintenance-catalog/page.tsx#L236>) — 4 מופעים בקובץ אחד
- [`apps/mobile-app/app/staff/customer-users/index.tsx:186`](../../apps/mobile-app/app/staff/customer-users/index.tsx#L186) — `submitLabel="שמירה"`
- [`apps/mobile-app/src/components/catalog-work.tsx:538`](../../apps/mobile-app/src/components/catalog-work.tsx#L538) — `submitLabel="שמירה"`

**"עדכון"** (Update) — **6 מופעים ב-6 קבצים** (3 בווב + 3 בטלפון, כזוגות
מקבילים ברור בין המסכים המקבילים):
- [`apps/admin-web/src/app/(app)/tickets/[id]/page.tsx:274`](<../../apps/admin-web/src/app/(app)/tickets/[id]/page.tsx#L274>) ↔ [`apps/mobile-app/app/staff/tickets/[id].tsx:225`](../../apps/mobile-app/app/staff/tickets/[id].tsx#L225)
- [`apps/admin-web/src/app/(app)/sos/[id]/page.tsx:548`](<../../apps/admin-web/src/app/(app)/sos/[id]/page.tsx#L548>) ↔ [`apps/mobile-app/app/staff/sos/[id].tsx:376`](../../apps/mobile-app/app/staff/sos/[id].tsx#L376)
- [`apps/admin-web/src/app/(app)/scheduling/[visitId]/page.tsx:332`](<../../apps/admin-web/src/app/(app)/scheduling/[visitId]/page.tsx#L332>) ↔ [`apps/mobile-app/app/staff/visits/[id].tsx:239`](../../apps/mobile-app/app/staff/visits/[id].tsx#L239)

**סה"כ, בבדיקת שתי מילים בלבד: 30 מופעים קשיחים על 25 קבצים.** התמונה המלאה
(כל כיתובי-הפעולה — "הוספה", "מחיקה", "ביטול הרשמה" וכו') ודאי גדולה יותר;
נבדקו רק שתי המילים הנפוצות ביותר כדוגמה מייצגת, לפי הנחיית "דגימה מייצגת +
ספירה כוללת" של המסמך.

**דוגמה חיובית לניגוד:** `CancelLink`/`ביטול` ב-`ui.tsx:375` היא בדיוק ההפך —
המילה קבועה *בתוך* הרכיב (`RowLink` עם `label="ביטול"` מקודד פנימית), כך שאף
קובץ קורא לא כותב אותה בעצמו. זה מוכיח שהצוות יודע איך למרכז כיתוב חוזר כשהוא
בוחר בכך — "שמירה"/"עדכון" פשוט לא קיבלו את הטיפול הזה.

---

## סיכום מספרי

- **ווב (`apps/admin-web/src/components/ui.tsx`):** 38 רכיבים מיוצאים + 4
  טיפוסים/ממשקים.
- **טלפון:** 14 רכיבים ב-`packages/mobile-core/src/ui.tsx` + 8 רכיבים (+ ייצוא-מחדש
  אחד של שניים קיימים) ב-`apps/mobile-app/src/components/staff-ui.tsx` —
  22 רכיבים סה"כ.
- **חוסר-עקביות:** ממצא מרכזי אחד (רכיב `Screen` לא-בשימוש + 68 כפילויות רקע
  ביד, עם סטיית `gap`), פער-וריאנט אחד (Badge בלי טון בטלפון), מיפוי-טון כפול
  קטן אחד בווב, מקום יחיד של Tailwind שרירותי מחוץ ל-`ui.tsx`, ו-30 מופעי
  כיתוב-כפתור קשיח על 25 קבצים (משתי מילים בלבד שנבדקו).
