import { Stack } from 'expo-router';

import { AppHeader, UnreadProvider } from '@/components/app-header';
import { SideMenuProvider } from '@/components/side-menu';
import { SurfaceGate } from '@/components/surface-gate';

/**
 * The staff surface: management and the office, on a phone.
 *
 * Two surfaces in one navigator, decided by role (DECISIONS.md section 18,
 * amended 2026-09-23). The owner gets a mirror of the web — the dashboard,
 * customers and sites, tickets, visits, quotes, charges and receipts,
 * expenses, SOS, approvals — through the same endpoints and the same matrix.
 * The office keeps the minimal surface: identity, the inbox, a pointer to the
 * web — and, since 2026-09-27, recording expenses (DECISIONS.md §41), and,
 * since 2026-09-28, the team directory (item 12ב). Every owner route says so
 * in words when the office reaches it.
 *
 * Every screen carries the one header (menu, title, inbox; the owner's
 * demonstration switch) and the side menu behind it — never a bottom bar
 * (owner instruction, 2026-09-28, item 6).
 */
export default function StaffLayout() {
  return (
    <SurfaceGate surface="staff">
      <UnreadProvider>
        <SideMenuProvider surface="staff">
          <Stack
            screenOptions={{
              header: (props) => <AppHeader surface="staff" props={props} />,
            }}
          >
            <Stack.Screen name="index" options={{ title: 'ארגמן' }} />
            <Stack.Screen name="notifications" options={{ title: 'הודעות' }} />
            <Stack.Screen name="profile" options={{ title: 'פרופיל' }} />
            <Stack.Screen name="team" options={{ title: 'הצוות' }} />

            <Stack.Screen name="tickets/index" options={{ title: 'תקלות' }} />
            <Stack.Screen name="tickets/new" options={{ title: 'פתיחת תקלה' }} />
            <Stack.Screen name="tickets/[id]" options={{ title: 'תקלה' }} />

            <Stack.Screen name="visits/index" options={{ title: 'לוח ביקורים' }} />
            <Stack.Screen name="visits/[id]" options={{ title: 'ביקור' }} />

            <Stack.Screen name="customers/index" options={{ title: 'לקוחות' }} />
            <Stack.Screen name="customers/[siteId]" options={{ title: 'כרטיס הסניף' }} />
            <Stack.Screen name="customers/c/[customerId]" options={{ title: 'כרטיס הלקוח' }} />
            <Stack.Screen name="plans/[siteId]" options={{ title: 'מסלול הסניף' }} />
            {/* Round 2d part 2: the site's preventive-maintenance plan. */}
            <Stack.Screen
              name="maintenance-plan/[siteId]"
              options={{ title: 'תוכנית תחזוקה מונעת' }}
            />
            <Stack.Screen name="customer-users/index" options={{ title: 'משתמשי לקוח' }} />
            <Stack.Screen name="customer-users/c/[customerId]" options={{ title: 'משתמשי העסק' }} />
            <Stack.Screen name="customer-users/new" options={{ title: 'הזמנת משתמש לקוח' }} />
            <Stack.Screen name="customer-users/[userId]" options={{ title: 'משתמש לקוח' }} />
            <Stack.Screen name="employees/index" options={{ title: 'עובדי ארגמן' }} />
            <Stack.Screen name="employees/new" options={{ title: 'הוספת עובד' }} />

            <Stack.Screen name="finance/index" options={{ title: 'כספים' }} />
            {/* The fuller month behind the home's "פירוט" (§28, amended 2026-09-29). */}
            <Stack.Screen name="finance/month" options={{ title: 'פירוט כסף החודש' }} />
            {/* Round 2c: the counters' lists, the customer's money, the cross-customer
                charges and the forecast, each its own screen. */}
            <Stack.Screen name="finance/lists/[kind]" options={{ title: 'פירוט כספים' }} />
            <Stack.Screen name="finance/customers/[customerId]" options={{ title: 'כספי הלקוח' }} />
            <Stack.Screen name="finance/charges" options={{ title: 'כל החיובים' }} />
            {/* Round 2d part 3 item א: every credit, incl. the general ones. */}
            <Stack.Screen name="finance/credit-notes" options={{ title: 'כל הזיכויים' }} />
            <Stack.Screen name="finance/forecast" options={{ title: 'צפי חיובים חודשי' }} />
            <Stack.Screen name="finance/sites/[siteId]/index" options={{ title: 'כספי הסניף' }} />
            <Stack.Screen
              name="finance/sites/[siteId]/charges"
              options={{ title: 'חיובי הסניף' }}
            />
            <Stack.Screen
              name="finance/sites/[siteId]/receipts"
              options={{ title: 'תקבולי הסניף' }}
            />
            <Stack.Screen name="finance/sites/[siteId]/[chargeId]" options={{ title: 'חיוב' }} />

            <Stack.Screen name="expenses/index" options={{ title: 'הוצאות' }} />
            <Stack.Screen name="expenses/[id]" options={{ title: 'הוצאה' }} />
            <Stack.Screen name="expenses/hour-cost" options={{ title: 'עלות שעת טכנאי' }} />
            <Stack.Screen name="expenses/imports/index" options={{ title: 'ייבוא הוצאות' }} />
            <Stack.Screen name="expenses/imports/[id]" options={{ title: 'קובץ ייבוא' }} />

            <Stack.Screen name="sos/index" options={{ title: 'קריאות חירום' }} />
            <Stack.Screen name="sos/new" options={{ title: 'פתיחת קריאת חירום' }} />
            <Stack.Screen name="sos/[id]" options={{ title: 'קריאת חירום' }} />

            <Stack.Screen name="quotes/index" options={{ title: 'הצעות מחיר' }} />
            <Stack.Screen name="quotes/new" options={{ title: 'הצעת מחיר חדשה' }} />
            <Stack.Screen name="quotes/[id]" options={{ title: 'הצעת מחיר' }} />

            <Stack.Screen name="approvals/index" options={{ title: 'אישורי זמן נוסף' }} />
            <Stack.Screen name="approvals/[id]" options={{ title: 'בקשה לזמן נוסף' }} />

            <Stack.Screen name="crm/index" options={{ title: 'לידים' }} />
            <Stack.Screen name="crm/leads/index" options={{ title: 'רשימת הלידים' }} />
            <Stack.Screen name="crm/leads/[id]/index" options={{ title: 'ליד' }} />
            <Stack.Screen name="crm/leads/[id]/convert" options={{ title: 'הפיכה ללקוח' }} />
            <Stack.Screen name="crm/import/index" options={{ title: 'ייבוא לידים' }} />
            <Stack.Screen name="crm/import/[id]" options={{ title: 'קובץ ייבוא לידים' }} />

            <Stack.Screen name="checklists/index" options={{ title: 'בדיקות תחזוקה' }} />
            <Stack.Screen name="checklists/[id]" options={{ title: 'עריכת הרשימה' }} />
            <Stack.Screen name="plan-templates/index" options={{ title: 'מחירון מסלולים' }} />
            <Stack.Screen name="plan-templates/[id]/index" options={{ title: 'מסלול מהמחירון' }} />
            <Stack.Screen name="plan-templates/[id]/sites" options={{ title: 'לקוחות במסלול' }} />
            <Stack.Screen name="maintenance-catalog/index" options={{ title: 'מחירון אחזקה' }} />
            <Stack.Screen
              name="maintenance-catalog/[tierId]/index"
              options={{ title: 'תעריף אחזקה' }}
            />
            <Stack.Screen
              name="maintenance-catalog/[tierId]/items"
              options={{ title: 'פריטים בתעריף' }}
            />
            <Stack.Screen name="audit/index" options={{ title: 'יומן פעולות' }} />
            <Stack.Screen name="reconciliation/index" options={{ title: 'עבודה שלא נשלחה' }} />
            <Stack.Screen name="reconciliation/[itemId]" options={{ title: 'פריט לטיפול' }} />
            <Stack.Screen name="search/index" options={{ title: 'חיפוש' }} />

            {/* A category's hub (2026-09-27, evening); the screen sets the category's name as its title. */}
            <Stack.Screen name="areas/[category]" options={{ title: 'ארגמן' }} />
          </Stack>
        </SideMenuProvider>
      </UnreadProvider>
    </SurfaceGate>
  );
}
