import type { EmployeeSummary, SiteSummary } from '@argaman/api-client';
import type { SiteRowRef } from '@argaman/client-core';
import type { ClosedSelectGroup, ClosedSelectOption } from '@argaman/mobile-core';

/**
 * What the round-2c list screens share: the closed-select choices their one
 * filter button offers, and the business←site reference their grouped lists
 * are shaped by. All of it is derived from the site list the screen already
 * reads (`useSites`), so no new endpoint is involved.
 */

/**
 * Sites as ClosedSelect groups — each business a group heading, its sites
 * inside, and the customer's name searchable on every site (principle 2).
 */
export function siteSelectGroups(sites: readonly SiteSummary[]): ClosedSelectGroup[] {
  const order: string[] = [];
  const byCustomer = new Map<string, { label: string; options: ClosedSelectOption[] }>();
  for (const site of sites) {
    let group = byCustomer.get(site.customer_id);
    if (group === undefined) {
      group = { label: site.customer_name, options: [] };
      byCustomer.set(site.customer_id, group);
      order.push(site.customer_id);
    }
    group.options.push({ value: site.id, label: site.name, search: site.customer_name });
  }
  return order.flatMap((id) => {
    const group = byCustomer.get(id);
    return group === undefined ? [] : [group];
  });
}

/** The businesses on the site list, one option each, in list order. */
export function customerOptions(sites: readonly SiteSummary[]): ClosedSelectOption[] {
  const seen = new Set<string>();
  const options: ClosedSelectOption[] = [];
  for (const site of sites) {
    if (seen.has(site.customer_id)) continue;
    seen.add(site.customer_id);
    options.push({ value: site.customer_id, label: site.customer_name });
  }
  return options;
}

/** The service areas in use on the site list, one option per spelling. */
export function serviceAreaOptions(sites: readonly SiteSummary[]): ClosedSelectOption[] {
  const seen = new Set<string>();
  const options: ClosedSelectOption[] = [];
  for (const site of sites) {
    const area = site.service_area;
    if (area == null || area === '' || seen.has(area)) continue;
    seen.add(area);
    options.push({ value: area, label: area });
  }
  return options;
}

/** Active technicians and seniors as options, for "טכנאי" filters and pickers. */
export function technicianOptions(employees: readonly EmployeeSummary[]): ClosedSelectOption[] {
  return employees
    .filter((employee) => employee.role === 'technician' || employee.role === 'senior_technician')
    .map((employee) => ({ value: employee.id, label: employee.full_name }));
}

/**
 * The business←site reference `groupRowsBySite` needs, looked up on the site
 * list. A site the caller may not read falls back to its id, so the row is
 * still shown — under a dash — rather than dropped.
 */
export function siteRowRefFrom(
  sites: readonly SiteSummary[] | null,
  siteId: string,
  fallbackName = '—',
): SiteRowRef {
  const site = sites?.find((candidate) => candidate.id === siteId);
  if (site === undefined) {
    return { customerId: siteId, customerName: fallbackName, siteId, siteName: '' };
  }
  return {
    customerId: site.customer_id,
    customerName: site.customer_name,
    siteId: site.id,
    siteName: site.name,
  };
}

/** How many of the given filter values are narrowing a list right now. */
export function activeFilterCount(values: readonly (string | null)[]): number {
  return values.filter((value) => value !== null && value !== '').length;
}
