import { describe, expect, it } from 'vitest';

import { appleMapsUrl, geoUrl, wazeAppUrl, wazeWebUrl } from './navigation-links.ts';

describe('navigation links (round 2a item 6)', () => {
  const address = 'יפו 97, ירושלים';

  it('asks Waze to navigate, with the address encoded', () => {
    expect(wazeAppUrl(address)).toBe(`waze://?q=${encodeURIComponent(address)}&navigate=yes`);
    expect(wazeAppUrl('a&b/c')).toBe('waze://?q=a%26b%2Fc&navigate=yes');
  });

  it("falls back to Android's chooser with a search, not a point", () => {
    expect(geoUrl(address)).toBe(`geo:0,0?q=${encodeURIComponent(address)}`);
  });

  it('has an iOS fallback and a browser link', () => {
    expect(appleMapsUrl('x y')).toBe('maps:0,0?q=x%20y');
    expect(wazeWebUrl('x y')).toBe('https://waze.com/ul?q=x%20y&navigate=yes');
  });
});
