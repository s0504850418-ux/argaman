/**
 * The nested-list shaping of round 2c principle 9: business, then site, then
 * the rows — computed once here so the Admin web and the mobile app group a
 * ticket board, a visit board and a money list exactly the same way.
 *
 * The two flattenings the principle names:
 *   - a business with ONE site collapses to a single heading, "העסק · הסניף";
 *   - a business and site that carry the same name are said once.
 */

export interface SiteRowRef {
  customerId: string;
  customerName: string;
  siteId: string;
  siteName: string;
}

export interface GroupedRowsSection<T> {
  key: string;
  title: string;
  items: T[];
}

export interface GroupedRows<T> {
  key: string;
  title: string;
  /** Present for a multi-site business: one section per site. */
  sections?: GroupedRowsSection<T>[];
  /** Present for a single-site business: the rows under the one heading. */
  items?: T[];
}

/** "העסק · הסניף", said once when the two names are the same. */
export function businessSiteTitle(customerName: string, siteName: string): string {
  const customer = customerName.trim();
  const site = siteName.trim();
  if (customer === site || site === '') return customer;
  if (customer === '') return site;
  return `${customer} · ${site}`;
}

/**
 * Groups rows by business and site, in the rows' own order (the caller
 * sorted them — open and urgent first, by date, by debt). Rows of the same
 * customer or site do not need to be adjacent.
 */
export function groupRowsBySite<T>(
  rows: readonly T[],
  ref: (row: T) => SiteRowRef,
): GroupedRows<T>[] {
  interface Bucket {
    customerName: string;
    siteOrder: string[];
    sites: Map<string, { siteName: string; items: T[] }>;
  }

  const order: string[] = [];
  const buckets = new Map<string, Bucket>();

  for (const row of rows) {
    const { customerId, customerName, siteId, siteName } = ref(row);
    let bucket = buckets.get(customerId);
    if (bucket === undefined) {
      bucket = { customerName, siteOrder: [], sites: new Map() };
      buckets.set(customerId, bucket);
      order.push(customerId);
    }
    let site = bucket.sites.get(siteId);
    if (site === undefined) {
      site = { siteName, items: [] };
      bucket.sites.set(siteId, site);
      bucket.siteOrder.push(siteId);
    }
    site.items.push(row);
  }

  return order.map((customerId) => {
    const bucket = buckets.get(customerId)!;
    if (bucket.siteOrder.length === 1) {
      const siteId = bucket.siteOrder[0]!;
      const site = bucket.sites.get(siteId) as { siteName: string; items: T[] };
      return {
        key: customerId,
        title: businessSiteTitle(bucket.customerName, site.siteName),
        items: site.items,
      };
    }
    return {
      key: customerId,
      title: bucket.customerName,
      sections: bucket.siteOrder.map((siteId) => {
        const site = bucket.sites.get(siteId) as { siteName: string; items: T[] };
        return { key: siteId, title: site.siteName, items: site.items };
      }),
    };
  });
}
