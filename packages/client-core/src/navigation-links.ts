/**
 * "ניווט" to an address (owner instruction, round 2a item 6, 2026-09-29).
 *
 * The phone tries Waze first — the app the business drives with — and, when
 * Waze is not installed, hands the address to Android's own chooser through
 * a `geo:` link, so whatever maps application the person has opens it. The
 * web cannot ask the phone which apps it has, so it links to Waze's own
 * address, which opens the app when it is there and Waze on the web when it
 * is not.
 *
 * The address is the site's, as typed; it is always percent-encoded, so a
 * comma, a slash or Hebrew never breaks the link.
 */

export function wazeAppUrl(address: string): string {
  return `waze://?q=${encodeURIComponent(address)}&navigate=yes`;
}

/** Android's chooser. `0,0` with a query means "search for this", not a point. */
export function geoUrl(address: string): string {
  return `geo:0,0?q=${encodeURIComponent(address)}`;
}

/** Apple Maps, the fallback on iOS, which has no `geo:` handler. */
export function appleMapsUrl(address: string): string {
  return `maps:0,0?q=${encodeURIComponent(address)}`;
}

/** For a browser: Waze's universal link. */
export function wazeWebUrl(address: string): string {
  return `https://waze.com/ul?q=${encodeURIComponent(address)}&navigate=yes`;
}
