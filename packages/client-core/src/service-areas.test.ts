import { describe, expect, it } from 'vitest';

import { NEW_SERVICE_AREA, resolveServiceAreaChoice, serviceAreaChoices } from './service-areas.ts';

describe('serviceAreaChoices', () => {
  it('preselects the listed spelling of the area a record already has', () => {
    expect(serviceAreaChoices(['חיפה', 'ירושלים'], ' ירושלים ')).toEqual({
      options: ['חיפה', 'ירושלים'],
      selected: 'ירושלים',
    });
    expect(serviceAreaChoices(['Tel Aviv'], 'tel aviv').selected).toBe('Tel Aviv');
  });

  it('keeps the record’s own area on offer when the list lacks it, so saving cannot clear it', () => {
    expect(serviceAreaChoices([], 'אילת')).toEqual({ options: ['אילת'], selected: 'אילת' });
  });

  it('preselects nothing for a record with no area', () => {
    expect(serviceAreaChoices(['חיפה'], null)).toEqual({ options: ['חיפה'], selected: '' });
    expect(serviceAreaChoices(['חיפה'], '  ').selected).toBe('');
  });
});

describe('resolveServiceAreaChoice', () => {
  it('reads the typed area only when "אזור חדש…" was chosen', () => {
    expect(resolveServiceAreaChoice(NEW_SERVICE_AREA, ' באר  שבע ')).toBe('באר שבע');
    expect(resolveServiceAreaChoice('חיפה', 'נכתב ולא נבחר')).toBe('חיפה');
  });

  it('reads no choice, or a new area left blank, as no area', () => {
    expect(resolveServiceAreaChoice('', '')).toBeNull();
    expect(resolveServiceAreaChoice(NEW_SERVICE_AREA, '   ')).toBeNull();
  });
});
