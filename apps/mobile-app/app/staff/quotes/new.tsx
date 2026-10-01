import { useState } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { createQuote } from '@argaman/api-client';
import {
  Button,
  ClosedSelect,
  ErrorPanel,
  Field,
  NumberField,
  normaliseAmount,
  useSession,
} from '@argaman/mobile-core';
import { QUOTE_SOURCES } from '@argaman/shared-types';
import type { QuoteSource } from '@argaman/shared-types';

import { CustomerSitePicker } from '@/components/customer-site-picker';
import { OwnerOnly } from '@/components/staff-ui';
import { QUOTE_SOURCE_LABELS } from '@/lib/quote-labels';
import { useAction, useSites } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * Opening a quote against a site, in the guided shape (round 2c principle
 * 5): the branch first, then what the work is and what was agreed.
 *
 * A price that is not on the price list needs management approval before the
 * outcome can be recorded. The price is a decimal string submitted exactly
 * as typed; nothing here parses it. A quote against a lead is opened from
 * the lead's card.
 */
export default function NewQuoteScreen() {
  return (
    <OwnerOnly>
      <NewQuoteForm />
    </OwnerOnly>
  );
}

function NewQuoteForm() {
  const { api } = useSession();
  const router = useRouter();
  const sites = useSites(api);
  const action = useAction();

  const [customerId, setCustomerId] = useState<string | null>(null);
  const [siteId, setSiteId] = useState<string | null>(null);
  const [source, setSource] = useState<QuoteSource>('technician_identified');
  const [description, setDescription] = useState('');
  const [isStandard, setIsStandard] = useState(true);
  const [agreedPrice, setAgreedPrice] = useState('');

  const submit = () => {
    if (siteId === null) return;
    action.run(async () => {
      const quote = await createQuote(api, {
        site_id: siteId,
        source,
        description: description.trim(),
        // A special price — not on the price list — is what makes management
        // approval a precondition for closing it.
        is_standard: isStandard,
        agreed_price: agreedPrice.trim() === '' ? null : normaliseAmount(agreedPrice),
      });
      router.replace(`/staff/quotes/${quote.id}`);
    }, 'הצעת המחיר נרשמה.');
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>הצעה חדשה</Text>
      <Text style={styles.hint}>
        מחיר מיוחד — שאינו לפי המחירון — יידרש לאישור הנהלה לפני רישום התוצאה.
      </Text>

      <CustomerSitePicker
        sites={sites.data ?? []}
        customerId={customerId}
        siteId={siteId}
        onPick={(next) => {
          setCustomerId(next.customerId);
          setSiteId(next.siteId);
        }}
        disabled={action.busy}
      />

      {siteId === null ? null : (
        <>
          <ClosedSelect
            label="מקור ההצעה"
            options={QUOTE_SOURCES.map((value) => ({
              value,
              label: QUOTE_SOURCE_LABELS[value],
            }))}
            value={source}
            onChange={(next) => {
              const found = QUOTE_SOURCES.find((value) => value === next);
              if (found !== undefined) setSource(found);
            }}
            disabled={action.busy}
          />
          <Field
            label="תיאור העבודה"
            value={description}
            onChangeText={setDescription}
            multiline
            editable={!action.busy}
          />
          <ClosedSelect
            label="תמחור"
            options={[
              { value: 'standard', label: 'מחיר לפי מחירון' },
              { value: 'special', label: 'מחיר מיוחד' },
            ]}
            value={isStandard ? 'standard' : 'special'}
            onChange={(next) => setIsStandard(next !== 'special')}
            disabled={action.busy}
          />
          <NumberField
            label="הסכום שסוכם (מספר עשרוני בשקלים, למשל 1450.00; אפשר להשאיר ריק)"
            kind="decimal"
            value={agreedPrice}
            onChangeText={setAgreedPrice}
            editable={!action.busy}
          />

          {action.error === null ? null : (
            <ErrorPanel message={action.error} reference={action.reference} />
          )}
          <Button
            label={action.busy ? 'שולח…' : 'פתיחת הצעה'}
            onPress={submit}
            disabled={action.busy || description.trim() === ''}
          />
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
