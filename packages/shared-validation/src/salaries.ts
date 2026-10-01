import { z } from 'zod';

import {
  clientChangeIdSchema,
  isoDateSchema,
  moneySchema,
  optionalText,
  uuidSchema,
} from './primitives.ts';

/**
 * Recording what an employee costs a month (owner approval 2026-10-01,
 * finding 19): a global monthly wage, a company car with its monthly cost,
 * and free benefit lines. Append-only — a change is a new record with its
 * own effective date — and never an hourly figure, a tax computation or a
 * payslip.
 */

export const salaryBenefitSchema = z.object({
  description: z.string().trim().min(1, 'יש לתאר את ההטבה.').max(200),
  amount: moneySchema,
});

export const recordSalarySchema = z
  .object({
    employee_id: uuidSchema,
    monthly_salary: moneySchema,
    car_provided: z.boolean(),
    car_monthly_cost: moneySchema.nullish(),
    benefits: z.array(salaryBenefitSchema).max(20).default([]),
    note: optionalText(1000),
    effective_from: isoDateSchema,
    client_change_id: clientChangeIdSchema.nullish(),
  })
  .refine((value) => value.car_provided || value.car_monthly_cost == null, {
    message: 'עלות רכב נרשמת רק כשיש רכב חברה.',
    path: ['car_monthly_cost'],
  });

export type RecordSalaryInput = z.infer<typeof recordSalarySchema>;
