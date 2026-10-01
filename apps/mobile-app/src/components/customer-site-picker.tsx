import { useMemo } from 'react';

import type { SiteSummary } from '@argaman/api-client';
import { ClosedSelect } from '@argaman/mobile-core';

/**
 * Choosing WHERE in the owner's words (fix run 2026-10-01, finding 15):
 * "לקוח" is the business, "סניף" is the location. The first field picks the
 * business (closed, searchable); the branch field exists only when that
 * business has more than one branch. A single-branch business resolves to
 * its one site the moment it is picked — no second field, and no raw site
 * name like "אין" shown where the business name should be.
 *
 * The site stays the entity underneath: the value in and out is a site id,
 * so no API, permission or data shape changes hands here.
 */
export function CustomerSitePicker({
  sites,
  siteId,
  customerId,
  onPick,
  disabled = false,
  allLabel,
  branchAllLabel,
  customerLabel = 'לקוח (עסק)',
  branchLabel = 'סניף',
}: {
  sites: readonly SiteSummary[];
  /** The resolved site, when one is. */
  siteId: string | null;
  /**
   * The chosen business while no site is resolved yet (a multi-branch
   * business before its branch was picked). The caller owns both halves so
   * a filter sheet can keep them across open/close.
   */
  customerId: string | null;
  onPick: (next: { customerId: string | null; siteId: string | null }) => void;
  disabled?: boolean;
  /**
   * A filter offers "all" (e.g. "כל הלקוחות") and may be cleared; a form
   * that must end on a site leaves this out.
   */
  allLabel?: string;
  /** A filter's branch field offers the whole business too ("כל הסניפים"). */
  branchAllLabel?: string;
  customerLabel?: string;
  branchLabel?: string;
}) {
  const byCustomer = useMemo(() => {
    const map = new Map<string, { name: string; sites: SiteSummary[] }>();
    for (const site of sites) {
      const entry = map.get(site.customer_id);
      if (entry === undefined) {
        map.set(site.customer_id, { name: site.customer_name, sites: [site] });
      } else {
        entry.sites.push(site);
      }
    }
    return map;
  }, [sites]);

  const chosenCustomer =
    customerId ??
    (siteId === null ? null : (sites.find((s) => s.id === siteId)?.customer_id ?? null));
  const chosen = chosenCustomer === null ? undefined : byCustomer.get(chosenCustomer);

  const customerOptions = [
    ...(allLabel === undefined ? [] : [{ value: '', label: allLabel }]),
    ...[...byCustomer.entries()].map(([id, entry]) => ({ value: id, label: entry.name })),
  ];

  return (
    <>
      <ClosedSelect
        label={customerLabel}
        options={customerOptions}
        value={chosenCustomer ?? (allLabel === undefined ? null : '')}
        onChange={(next) => {
          const picked = next === '' || next === null ? undefined : byCustomer.get(next);
          if (picked === undefined) {
            onPick({ customerId: null, siteId: null });
            return;
          }
          // One branch: the business IS the site — resolve it on the spot.
          onPick(
            picked.sites.length === 1
              ? { customerId: next, siteId: picked.sites[0]?.id ?? null }
              : { customerId: next, siteId: null },
          );
        }}
        placeholder={allLabel ?? 'בחירת לקוח'}
        searchable
        disabled={disabled}
      />
      {chosen !== undefined && chosen.sites.length > 1 ? (
        <ClosedSelect
          label={branchLabel}
          options={[
            ...(branchAllLabel === undefined ? [] : [{ value: '', label: branchAllLabel }]),
            ...chosen.sites.map((site) => ({ value: site.id, label: site.name })),
          ]}
          value={siteId ?? (branchAllLabel === undefined ? null : '')}
          onChange={(next) => {
            onPick({ customerId: chosenCustomer, siteId: next === '' ? null : next });
          }}
          placeholder={branchAllLabel ?? 'בחירת סניף'}
          disabled={disabled}
        />
      ) : null}
    </>
  );
}
