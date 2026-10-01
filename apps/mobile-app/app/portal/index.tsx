import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { Linking, Pressable, ScrollView, Text, View } from 'react-native';
import { MessageCircle, Phone, TriangleAlert } from 'lucide-react-native';

import {
  listPortalDocuments,
  listSiteCharges,
  listSites,
  listTickets,
  listVisits,
  respondToVisit,
} from '@argaman/api-client';
import type { VisitSummary } from '@argaman/api-client';
import { addDaysToIsoDate, businessDate, whatsAppDigits } from '@argaman/business-rules';
import { OFFICE_PHONE, nativeFonts, palette, radii } from '@argaman/design-tokens';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  DateField,
  ErrorPanel,
  Field,
  ListRow,
  Loading,
  Note,
  SectionTitle,
  displayMessage,
  errorReference,
  formatIsoDate,
  formatIsoDateLong,
  formatLocalTime,
  formatMoney,
  newClientChangeId,
  useAsync,
  useSession,
  useUiProfile,
} from '@argaman/mobile-core';
import { TICKET_STATUS_LABELS, VISIT_STATUS_LABELS, labelFor } from '@argaman/shared-types';

import {
  asCustomer,
  foldedLineLabel,
  groupTicketsForPortal,
  HOME_DOCUMENTS_SHOWN,
  isAccountOwner,
  visitAnswerOptions,
  visitAnswerSummary,
  visitResolutionSummary,
} from '@argaman/client-core';

import { PortalDocumentCard } from '@/components/portal-documents';

/**
 * The customer's home (Portal.html): the greeting, the next visit as one
 * card with its date in the warm square, the balance on the dark surface for
 * the account owner, the latest documents, the recent tickets below them, and
 * at the foot the three ways to reach Argaman — WhatsApp, the telephone, and
 * an emergency.
 *
 * Round 2a item 8 (owner instruction, 2026-09-29): the next-visit card
 * carries "אישור" and "שינוי מועד", each asked in the app's own dialog, and
 * the address as text (finding 12: navigation left the portal); "מסמכים אחרונים" takes the place of the recent
 * tickets, which move to the row below.
 *
 * Every read is scoped server-side to the sites this customer user may
 * reach. The counts are read together and fail independently: one refused
 * read must not blank the page.
 */

/** Enough sites for a home-screen balance; past this the card links instead. */
const BALANCE_SITES = 5;

const MONTHS = [
  'ינואר',
  'פברואר',
  'מרץ',
  'אפריל',
  'מאי',
  'יוני',
  'יולי',
  'אוגוסט',
  'ספטמבר',
  'אוקטובר',
  'נובמבר',
  'דצמבר',
];

export default function HomeScreen() {
  const { api, actor, actorError, reloadActor } = useSession();
  const router = useRouter();
  const profile = useUiProfile();

  const customer = asCustomer(actor);
  const mayApprove = isAccountOwner(actor);

  const today = businessDate(new Date());
  const horizon = addDaysToIsoDate(today, 60);

  const load = useCallback(
    async () => {
      const [visits, tickets, documents, balance, namedSites] = await Promise.all([
        listVisits(api, { from: today, to: horizon, status: 'scheduled', limit: 1 }),
        listTickets(api, { limit: 3 }).catch(() => null),
        listPortalDocuments(api, { limit: HOME_DOCUMENTS_SHOWN }).catch(() => null),
        mayApprove ? readBalance() : Promise.resolve(null),
        // The branch names for the grouped defects (findings 10-11).
        listSites(api, { limit: 200 })
          .then((page) => page.items)
          .catch(() => []),
      ]);

      async function readBalance(): Promise<{ total: string; partial: boolean } | null> {
        try {
          const sites = await listSites(api, { limit: BALANCE_SITES });
          const balances = await Promise.all(
            sites.items.map(async (site) => {
              const charges = await listSiteCharges(api, site.id, { limit: 1 });
              return Number(charges.outstanding_balance);
            }),
          );
          const total = balances.reduce((sum, value) => sum + (Number.isNaN(value) ? 0 : value), 0);
          return { total: total.toFixed(2), partial: sites.meta.next_cursor != null };
        } catch {
          return null;
        }
      }

      return {
        nextVisit: visits.items[0] ?? null,
        tickets: tickets?.items ?? [],
        documents: documents?.items ?? null,
        balance,
        sites: namedSites,
      };
    },
    // The dates are derived from today and change only when the day does.
    [api, today, horizon, mayApprove],
  );

  const state = useAsync(load, [api, today, mayApprove]);

  if (actorError !== null) {
    return (
      <View
        style={{ flex: 1, padding: profile.space.screenPadding, backgroundColor: palette.base }}
      >
        <ErrorPanel message={actorError} onRetry={reloadActor} />
      </View>
    );
  }

  const text = profile.text;

  return (
    <View style={{ flex: 1, backgroundColor: palette.base }}>
      <ScrollView
        contentContainerStyle={{ padding: profile.space.screenPadding, gap: 14, paddingBottom: 16 }}
      >
        <View style={{ gap: 2 }}>
          <Text
            style={{
              fontSize: text.help,
              fontFamily: nativeFonts.heading.bold,
              color: palette.blue,
              textAlign: 'right',
            }}
          >
            שלום
          </Text>
          <Text
            style={{
              fontSize: text.screenTitle,
              fontFamily: nativeFonts.heading.extrabold,
              color: palette.ink,
              textAlign: 'right',
            }}
          >
            {actor?.full_name ?? ''}
          </Text>
          {customer?.customer_name == null ? null : (
            <Text
              style={{
                fontSize: text.help,
                fontFamily: nativeFonts.body.regular,
                color: palette.muted,
                textAlign: 'right',
              }}
            >
              {customer.customer_name}
            </Text>
          )}
        </View>

        {state.loading ? (
          <Loading />
        ) : state.error !== null ? (
          <ErrorPanel
            message={state.error}
            reference={state.errorReference}
            onRetry={state.reload}
          />
        ) : (
          <>
            <NextVisitCard
              visit={state.data?.nextVisit ?? null}
              onAll={() => router.push('/portal/visits')}
              onAnswered={state.reload}
            />

            {mayApprove && state.data?.balance != null ? (
              <BalanceCard
                total={state.data.balance.total}
                partial={state.data.balance.partial}
                onOpen={() => router.push('/portal/finance')}
              />
            ) : null}

            <Button label="פתיחת תקלה חדשה" onPress={() => router.push('/portal/tickets/new')} />

            <SectionTitle>מסמכים אחרונים</SectionTitle>
            {state.data?.documents == null ? (
              <Note>לא ניתן לטעון את המסמכים כרגע.</Note>
            ) : state.data.documents.length === 0 ? (
              <Note>
                {mayApprove
                  ? 'דוחות ביקור, חיובים ותשלומים יופיעו כאן.'
                  : 'דוחות ביקור יופיעו כאן אחרי הביקור הראשון.'}
              </Note>
            ) : (
              state.data.documents.map((document) => (
                <PortalDocumentCard
                  key={`${document.kind}-${document.id}`}
                  document={document}
                  onOpen={(href) => router.push(href)}
                />
              ))
            )}
            <Button
              label="הכול"
              tone="secondary"
              onPress={() => router.push('/portal/documents')}
            />

            <SectionTitle>התקלות האחרונות</SectionTitle>
            {/* Findings 10-11: split by branch, defects of the same upcoming
                visit folded into one "ביקור קרוב" row; the full opened view
                lives on "כל התקלות". */}
            {state.data === null || state.data.tickets.length === 0 ? (
              <Note>עדיין לא נפתחו תקלות.</Note>
            ) : (
              groupTicketsForPortal(
                state.data.tickets,
                new Map((state.data.sites ?? []).map((site) => [site.id, site.name])),
                today,
              ).map((section) => (
                <View key={section.siteId} style={{ gap: 8 }}>
                  {(state.data?.sites ?? []).length > 1 ? (
                    <Text
                      accessibilityRole="header"
                      style={{
                        fontSize: text.label,
                        fontFamily: nativeFonts.heading.bold,
                        color: palette.ink,
                        textAlign: 'right',
                        marginTop: 4,
                      }}
                    >
                      {section.siteName === '' ? 'סניף' : section.siteName}
                    </Text>
                  ) : null}
                  {section.upcoming.map((group) => (
                    <ListRow
                      key={group.visitId}
                      title={`ביקור קרוב · ${formatIsoDate(group.date)}`}
                      line2={group.lines.map(foldedLineLabel).join(' · ')}
                      onPress={() => router.push('/portal/tickets')}
                    />
                  ))}
                  {section.rest.map((ticket) => (
                    <ListRow
                      key={ticket.id}
                      title={ticket.title}
                      badge={labelFor(TICKET_STATUS_LABELS, ticket.status)}
                      onPress={() => router.push(`/portal/tickets/${ticket.id}`)}
                    />
                  ))}
                </View>
              ))
            )}
            <Button
              label="כל התקלות"
              tone="secondary"
              onPress={() => router.push('/portal/tickets')}
            />
            {mayApprove ? null : (
              <Note>חיובים, מסלול ואישור תוספות זמן פתוחים לבעל החשבון הראשי בארגון שלכם.</Note>
            )}
          </>
        )}
      </ScrollView>

      {/* The three ways to reach Argaman, always at hand (Portal.html). */}
      <View
        style={{
          flexDirection: 'row-reverse',
          gap: 10,
          padding: profile.space.screenPadding,
          paddingTop: 10,
          borderTopWidth: 1,
          borderTopColor: palette.sand,
          backgroundColor: palette.base,
        }}
      >
        <FooterAction
          label="וואטסאפ"
          icon={<MessageCircle color={palette.blueDeep} size={18} />}
          onPress={() => {
            const digits = whatsAppDigits(OFFICE_PHONE);
            if (digits !== null) void Linking.openURL(`https://wa.me/${digits}`);
          }}
        />
        <FooterAction
          label="התקשרו"
          icon={<Phone color={palette.blueDeep} size={18} />}
          onPress={() => {
            void Linking.openURL(`tel:${OFFICE_PHONE.replaceAll('-', '')}`);
          }}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="קריאת חירום"
          onPress={() => router.push('/portal/sos/new')}
          style={{
            minHeight: profile.control.buttonMd,
            paddingHorizontal: 16,
            borderRadius: radii.md,
            borderWidth: 1.5,
            borderColor: palette.errBorder,
            backgroundColor: palette.errBg,
            flexDirection: 'row-reverse',
            alignItems: 'center',
            gap: 6,
          }}
        >
          <TriangleAlert color={palette.errText} size={17} />
          <Text
            style={{
              fontSize: text.label,
              fontFamily: nativeFonts.heading.extrabold,
              color: palette.errText,
            }}
          >
            SOS
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

/**
 * The next visit, with its date in the warm square (Portal.html), the way
 * there, the customer's answer so far and the two answers they may give
 * (owner instruction, round 2a item 8, 2026-09-29).
 *
 * What is offered follows the API's own rules (`visitAnswerOptions`): no
 * "אישור" once confirmed, no "שינוי מועד" inside the last week — the owner's
 * sentence stands in its place. Each answer is asked in the app's own dialog;
 * one change id per opened dialog, so a double tap records one answer. A
 * refusal that comes back anyway is shown in the dialog.
 */
function NextVisitCard({
  visit,
  onAll,
  onAnswered,
}: {
  visit: VisitSummary | null;
  onAll: () => void;
  onAnswered: () => void;
}) {
  const { api } = useSession();
  const profile = useUiProfile();
  const text = profile.text;

  const [dialog, setDialog] = useState<'confirm' | 'change' | null>(null);
  const [changeId, setChangeId] = useState<string>('');
  const [requestedDate, setRequestedDate] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ message: string; reference: string | null } | null>(
    null,
  );

  if (visit === null) {
    return (
      <Card emphasis>
        <SectionTitle>הביקור הבא שלכם</SectionTitle>
        <Note>אין ביקור מתוכנן כרגע. נעדכן ברגע שייקבע מועד.</Note>
        <Button label="כל הביקורים" tone="secondary" onPress={onAll} />
      </Card>
    );
  }

  const day = visit.scheduled_date.slice(8, 10);
  const monthIndex = Number(visit.scheduled_date.slice(5, 7)) - 1;
  const options = visitAnswerOptions(visit, new Date());
  const response = visit.customer_response ?? null;
  const tomorrow = addDaysToIsoDate(businessDate(new Date()), 1);

  const open = (which: 'confirm' | 'change') => {
    setChangeId(newClientChangeId());
    setRequestedDate('');
    setNote('');
    setFailure(null);
    setDialog(which);
  };

  const send = () => {
    if (busy || dialog === null) return;
    setBusy(true);
    setFailure(null);
    respondToVisit(api, visit.id, {
      action: dialog === 'confirm' ? 'confirm' : 'request_change',
      ...(dialog === 'change'
        ? {
            requested_date: requestedDate === '' ? null : requestedDate,
            note: note.trim() === '' ? null : note.trim(),
          }
        : {}),
      client_change_id: changeId,
    })
      .then(() => {
        setDialog(null);
        onAnswered();
      })
      .catch((thrown: unknown) => {
        setFailure({ message: displayMessage(thrown), reference: errorReference(thrown) });
      })
      .finally(() => {
        setBusy(false);
      });
  };

  return (
    <Card emphasis>
      <View
        style={{
          flexDirection: 'row-reverse',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <SectionTitle>הביקור הבא שלכם</SectionTitle>
        <Badge label={labelFor(VISIT_STATUS_LABELS, visit.status)} />
      </View>
      <View style={{ flexDirection: 'row-reverse', alignItems: 'center', gap: 14 }}>
        <View
          style={{
            width: 62,
            height: 66,
            borderRadius: radii.md,
            backgroundColor: palette.surface,
            alignItems: 'center',
            justifyContent: 'center',
            gap: 0,
          }}
        >
          <Text
            style={{
              fontSize: text.bigNumber - 6,
              fontFamily: nativeFonts.heading.extrabold,
              color: palette.ink,
              lineHeight: text.bigNumber - 4,
            }}
          >
            {day}
          </Text>
          <Text
            style={{
              fontSize: text.caption,
              fontFamily: nativeFonts.heading.bold,
              color: palette.muted,
            }}
          >
            {MONTHS[monthIndex] ?? ''}
          </Text>
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text
            style={{
              fontSize: text.body,
              fontFamily: nativeFonts.heading.bold,
              color: palette.ink,
              textAlign: 'right',
            }}
          >
            {visit.site_name}
          </Text>
          <Text
            style={{
              fontSize: text.help,
              fontFamily: nativeFonts.body.regular,
              color: palette.muted,
              textAlign: 'right',
            }}
          >
            {formatIsoDateLong(visit.scheduled_date)} ·{' '}
            {formatLocalTime(visit.scheduled_start_time)}
          </Text>
          <Text
            style={{
              fontSize: text.help,
              fontFamily: nativeFonts.body.regular,
              color: palette.muted,
              textAlign: 'right',
            }}
          >
            {visit.site_address}
          </Text>
        </View>
      </View>

      {response === null ? null : (
        <Text
          style={{
            fontSize: text.help,
            fontFamily: nativeFonts.body.semibold,
            color: palette.ink,
            textAlign: 'right',
          }}
        >
          {visitAnswerSummary(response, 'customer', formatIsoDate)}
        </Text>
      )}
      {/* "המשרד טיפל בבקשה" — the office marked the request handled (round 2b item 8). */}
      {response?.resolution == null ? null : (
        <Text
          style={{
            fontSize: text.help,
            fontFamily: nativeFonts.body.semibold,
            color: palette.successText,
            textAlign: 'right',
          }}
        >
          {visitResolutionSummary(response.resolution, 'customer')}
        </Text>
      )}

      {options.mayConfirm || options.mayRequestChange ? (
        <View style={{ flexDirection: 'row-reverse', gap: 10 }}>
          {options.mayConfirm ? (
            <View style={{ flex: 1 }}>
              <Button label="אישור הביקור" onPress={() => open('confirm')} />
            </View>
          ) : null}
          {options.mayRequestChange ? (
            <View style={{ flex: 1 }}>
              <Button label="שינוי מועד" tone="secondary" onPress={() => open('change')} />
            </View>
          ) : null}
        </View>
      ) : null}
      {options.changeClosedMessage === null ? null : <Note>{options.changeClosedMessage}</Note>}

      {/* The address stays as text (finding 12, 2026-10-01): the customer
          knows where their own branch is; navigation stays with the
          technician and the office. */}
      <Button label="כל הביקורים" tone="secondary" onPress={onAll} />

      <ConfirmDialog
        visible={dialog === 'confirm'}
        title="אישור הביקור"
        message={`לאשר שהביקור ב${formatIsoDateLong(visit.scheduled_date)} בשעה ${formatLocalTime(visit.scheduled_start_time)} מתאים לכם?`}
        confirmLabel="אישור הביקור"
        busy={busy}
        onConfirm={send}
        onCancel={() => setDialog(null)}
      >
        {failure === null ? null : (
          <ErrorPanel message={failure.message} reference={failure.reference} />
        )}
      </ConfirmDialog>

      <ConfirmDialog
        visible={dialog === 'change'}
        title="בקשה לשינוי מועד"
        message="הבקשה תגיע למשרד, שיחזור אליכם לתיאום. עד אז המועד הנוכחי נשאר בתוקף."
        confirmLabel="שליחת הבקשה"
        busy={busy}
        onConfirm={send}
        onCancel={() => setDialog(null)}
      >
        <DateField
          label="תאריך מבוקש (לא חובה)"
          value={requestedDate}
          onChange={setRequestedDate}
          minimumDate={tomorrow}
          clearable
          editable={!busy}
        />
        <Field
          label="הערה (לא חובה)"
          value={note}
          onChangeText={setNote}
          multiline
          maxLength={1000}
          editable={!busy}
        />
        {failure === null ? null : (
          <ErrorPanel message={failure.message} reference={failure.reference} />
        )}
      </ConfirmDialog>
    </Card>
  );
}

/** The balance on the dark surface with the gold bar (Portal.html). */
function BalanceCard({
  total,
  partial,
  onOpen,
}: {
  total: string;
  partial: boolean;
  onOpen: () => void;
}) {
  const profile = useUiProfile();
  const text = profile.text;
  return (
    <View
      style={{
        borderRadius: radii.lg,
        backgroundColor: palette.bluePress,
        borderTopWidth: 5,
        borderTopColor: palette.gold,
        padding: profile.space.cardPadding,
        gap: 12,
      }}
    >
      <View style={{ gap: 2 }}>
        <Text
          style={{
            fontSize: text.help,
            fontFamily: nativeFonts.body.regular,
            color: palette.mist,
            textAlign: 'right',
          }}
        >
          {partial ? 'יתרה לתשלום (חלק מהסניפים)' : 'יתרה לתשלום'}
        </Text>
        <Text
          style={{
            fontSize: text.bigNumber,
            fontFamily: nativeFonts.heading.extrabold,
            color: palette.white,
            textAlign: 'right',
          }}
        >
          {formatMoney(total)}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        onPress={onOpen}
        style={{
          minHeight: profile.control.buttonMd,
          borderRadius: radii.md,
          backgroundColor: palette.white,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Text
          style={{
            fontSize: text.label,
            fontFamily: nativeFonts.heading.extrabold,
            color: palette.blueDeep,
          }}
        >
          לחיובים וליתרה
        </Text>
      </Pressable>
    </View>
  );
}

function FooterAction({
  label,
  icon,
  onPress,
}: {
  label: string;
  icon: React.ReactNode;
  onPress: () => void;
}) {
  const profile = useUiProfile();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={{
        flex: 1,
        minHeight: profile.control.buttonMd,
        borderRadius: radii.md,
        borderWidth: 1.5,
        borderColor: palette.sand,
        backgroundColor: palette.white,
        flexDirection: 'row-reverse',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
      }}
    >
      {icon}
      <Text
        style={{
          fontSize: profile.text.label,
          fontFamily: nativeFonts.heading.bold,
          color: palette.blueDeep,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}
