import { describe, expect, it } from 'vitest';

import { businessSiteTitle, groupRowsBySite } from './grouped-rows.ts';

interface Row {
  id: string;
  customerId: string;
  customerName: string;
  siteId: string;
  siteName: string;
}

const ref = (row: Row) => ({
  customerId: row.customerId,
  customerName: row.customerName,
  siteId: row.siteId,
  siteName: row.siteName,
});

function row(id: string, customer: [string, string], site: [string, string]): Row {
  return {
    id,
    customerId: customer[0],
    customerName: customer[1],
    siteId: site[0],
    siteName: site[1],
  };
}

describe('businessSiteTitle', () => {
  it('joins the business and the site with a dot', () => {
    expect(businessSiteTitle('מאפיית הבוקר', 'סניף הרצל')).toBe('מאפיית הבוקר · סניף הרצל');
  });

  it('says a shared name once', () => {
    expect(businessSiteTitle('קפה נמרוד', 'קפה נמרוד')).toBe('קפה נמרוד');
  });

  it('survives a blank side', () => {
    expect(businessSiteTitle('קפה נמרוד', '')).toBe('קפה נמרוד');
    expect(businessSiteTitle('', 'סניף הרצל')).toBe('סניף הרצל');
  });
});

describe('groupRowsBySite', () => {
  it('flattens a single-site business to one heading and keeps its rows', () => {
    const groups = groupRowsBySite(
      [
        row('t1', ['c1', 'מאפיית הבוקר'], ['s1', 'סניף הרצל']),
        row('t2', ['c1', 'מאפיית הבוקר'], ['s1', 'סניף הרצל']),
      ],
      ref,
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]?.title).toBe('מאפיית הבוקר · סניף הרצל');
    expect(groups[0]?.sections).toBeUndefined();
    expect(groups[0]?.items?.map((item) => item.id)).toEqual(['t1', 't2']);
  });

  it('gives a multi-site business site sections under the business heading', () => {
    const groups = groupRowsBySite(
      [
        row('t1', ['c1', 'מאפיית הבוקר'], ['s1', 'סניף הרצל']),
        row('t2', ['c1', 'מאפיית הבוקר'], ['s2', 'סניף העצמאות']),
        row('t3', ['c1', 'מאפיית הבוקר'], ['s1', 'סניף הרצל']),
      ],
      ref,
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]?.title).toBe('מאפיית הבוקר');
    expect(groups[0]?.items).toBeUndefined();
    expect(groups[0]?.sections?.map((section) => section.title)).toEqual([
      'סניף הרצל',
      'סניף העצמאות',
    ]);
    expect(groups[0]?.sections?.[0]?.items.map((item) => item.id)).toEqual(['t1', 't3']);
  });

  it('keeps the rows own order across interleaved businesses', () => {
    const groups = groupRowsBySite(
      [
        row('t1', ['c2', 'קפה נמרוד'], ['s3', 'קפה נמרוד']),
        row('t2', ['c1', 'מאפיית הבוקר'], ['s1', 'סניף הרצל']),
        row('t3', ['c2', 'קפה נמרוד'], ['s3', 'קפה נמרוד']),
      ],
      ref,
    );
    expect(groups.map((group) => group.title)).toEqual(['קפה נמרוד', 'מאפיית הבוקר · סניף הרצל']);
    expect(groups[0]?.items?.map((item) => item.id)).toEqual(['t1', 't3']);
  });
});
