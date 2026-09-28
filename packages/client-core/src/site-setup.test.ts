import { describe, expect, it } from 'vitest';

import { VISIT_DAYS, initialPlanFromTemplate, techniciansForArea } from './site-setup.ts';

const WEEKLY = {
  id: 't-weekly',
  visits_per_month: 4,
  hours_per_visit: '2.00',
  monthly_price: '2400.00',
  sos_hourly_rate: '250.00',
};
const BASIC = { ...WEEKLY, id: 't-basic', visits_per_month: 2, hours_per_visit: '1.00' };

describe('the first plan of a new customer (round 2a item 9)', () => {
  it('takes every term from the package and adds the weekly pattern', () => {
    const plan = initialPlanFromTemplate(WEEKLY, {
      validFrom: '2026-10-05',
      dayOfWeek: 2,
      startTime: '09:30',
    });
    expect(plan).toEqual({
      based_on_template_id: 't-weekly',
      visits_per_month: 4,
      hours_per_visit: '2.00',
      monthly_price: '2400.00',
      sos_hourly_rate: '250.00',
      valid_from: '2026-10-05',
      change_reason: 'הקמת לקוח',
      pattern: {
        frequency: 'weekly',
        day_of_week: 2,
        start_time_local: '09:30',
        duration_minutes: 120,
        anchor_date: '2026-10-05',
      },
    });
  });

  it('writes a two-visit package as biweekly, lasting its hours', () => {
    const plan = initialPlanFromTemplate(BASIC, {
      validFrom: '2026-10-05',
      dayOfWeek: 0,
      startTime: '08:00',
    });
    expect(plan.pattern.frequency).toBe('biweekly');
    expect(plan.pattern.duration_minutes).toBe(60);
  });

  it('never offers Friday or Saturday as the visit day', () => {
    expect(VISIT_DAYS.map((day) => day.value)).toEqual([0, 1, 2, 3, 4]);
  });
});

describe('choosing the regular technician', () => {
  const staff = [
    { id: '1', full_name: 'תמר', role: 'technician', territory: 'ירושלים' },
    { id: '2', full_name: 'אבי', role: 'senior_technician', territory: ' ירושלים ' },
    { id: '3', full_name: 'גיל', role: 'technician', territory: 'אשדוד' },
    { id: '4', full_name: 'דנה', role: 'technician', territory: null },
    { id: '5', full_name: 'מזכירה', role: 'office_staff', territory: 'ירושלים' },
  ];

  it("puts the site's area first, then everyone else, technicians only", () => {
    const { sameArea, otherAreas } = techniciansForArea(staff, 'ירושלים');
    expect(sameArea.map((person) => person.id)).toEqual(['2', '1']);
    expect(otherAreas.map((person) => person.id)).toEqual(['3', '4']);
  });

  it('lists everyone as another area when the site has none', () => {
    const { sameArea, otherAreas } = techniciansForArea(staff, null);
    expect(sameArea).toEqual([]);
    expect(otherAreas).toHaveLength(4);
  });
});
