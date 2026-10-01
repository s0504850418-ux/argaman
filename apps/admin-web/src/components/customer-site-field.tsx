import { useId } from 'react';

import { HiddenField, SelectField } from '@/components/ui';

/**
 * Choosing WHERE in the owner's words (fix run 2026-10-01, finding 15):
 * "לקוח (עסק)" first, then "סניף" — and the branch field exists only for a
 * business that has more than one branch. A single-branch business resolves
 * to its one site through a hidden field, so no raw site name is shown and
 * nothing extra is asked.
 *
 * Nothing on this interface runs in the browser, so the reveal is CSS alone,
 * in the idiom of ServiceAreaField: every branch block is hidden, and a
 * `:has()` rule per multi-branch business shows its block when its option is
 * the checked one. Every `site_id__<customerId>` field submits; the server
 * reads only the one named by the submitted `customer_id`
 * (`customerSiteField`, lib/forms.ts), so the hidden rest are inert.
 */
export interface PickerSite {
  id: string;
  name: string;
  customer_id: string;
  customer_name: string;
}

export function CustomerSiteFormField({
  sites,
  customers,
  required = false,
  defaultSiteId,
  customerLabel = 'לקוח (עסק)',
  branchLabel = 'סניף',
  customerEmptyLabel = 'בחרו לקוח',
  branchEmptyLabel = 'בחרו סניף',
  branchOptional = false,
}: {
  sites: readonly PickerSite[];
  /**
   * The business list, when it is wider than the businesses with sites
   * (the expense form attaches money to a customer with or without one).
   * Left out, the businesses are read off the site list.
   */
  customers?: readonly { id: string; name: string }[];
  required?: boolean;
  defaultSiteId?: string | null;
  customerLabel?: string;
  branchLabel?: string;
  /** The '' option of the business field: "בחרו לקוח", or "ללא שיוך". */
  customerEmptyLabel?: string;
  /** The '' option of the branch field. */
  branchEmptyLabel?: string;
  /**
   * An attribution field (the expense form) keeps the branch a choice even
   * for a single-branch business — attaching at customer level is real
   * there — so nothing is resolved behind the person's back.
   */
  branchOptional?: boolean;
}) {
  const uid = useId();

  const order: string[] = [];
  const byCustomer = new Map<string, { name: string; sites: PickerSite[] }>();
  if (customers !== undefined) {
    for (const customer of customers) {
      if (!byCustomer.has(customer.id)) {
        byCustomer.set(customer.id, { name: customer.name, sites: [] });
        order.push(customer.id);
      }
    }
  }
  for (const site of sites) {
    let entry = byCustomer.get(site.customer_id);
    if (entry === undefined) {
      // A business list was given and this site's business is not on it:
      // the caller scoped the businesses on purpose, so the site stays out.
      if (customers !== undefined) continue;
      entry = { name: site.customer_name, sites: [] };
      byCustomer.set(site.customer_id, entry);
      order.push(site.customer_id);
    }
    entry.sites.push(site);
  }

  const defaultCustomer =
    defaultSiteId == null
      ? ''
      : (sites.find((site) => site.id === defaultSiteId)?.customer_id ?? '');

  const branchChoosers = order.filter((id) => {
    const entry = byCustomer.get(id);
    if (entry === undefined) return false;
    return entry.sites.length > 1 || (branchOptional && entry.sites.length === 1);
  });

  const css = [
    `[data-csf="${uid}"] [data-branch]{display:none}`,
    ...branchChoosers.map(
      (id) =>
        `[data-csf="${uid}"]:has(select[name="customer_id"] option[value="${id}"]:checked) [data-branch="${id}"]{display:block}`,
    ),
  ].join('\n');

  return (
    <div data-csf={uid} className="space-y-3">
      <style>{css}</style>
      <SelectField
        name="customer_id"
        label={customerLabel}
        required={required}
        defaultValue={defaultCustomer}
        options={[
          { value: '', label: customerEmptyLabel },
          ...order.map((id) => ({ value: id, label: byCustomer.get(id)?.name ?? id })),
        ]}
      />
      {order.map((id) => {
        const entry = byCustomer.get(id);
        if (entry === undefined || entry.sites.length === 0) return null;
        const only = entry.sites.length === 1 ? entry.sites[0] : undefined;
        if (only !== undefined && !branchOptional) {
          return <HiddenField key={id} name={`site_id__${id}`} value={only.id} />;
        }
        return (
          <div key={id} data-branch={id}>
            <SelectField
              name={`site_id__${id}`}
              label={branchLabel}
              defaultValue={defaultCustomer === id ? (defaultSiteId ?? '') : ''}
              options={[
                { value: '', label: branchEmptyLabel },
                ...entry.sites.map((site) => ({ value: site.id, label: site.name })),
              ]}
            />
          </div>
        );
      })}
    </div>
  );
}
