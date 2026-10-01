import type { ApiClient, RequestOptions } from './client.ts';

/**
 * Employee salaries (owner approval 2026-10-01, finding 19). Owner-only on
 * every path; every amount is a decimal string and the totals are the
 * server's — no screen adds money up. Append-only: a change is a new record
 * with its own effective date.
 */

export interface SalaryBenefit {
  description: string;
  amount: string;
}

export interface SalaryRecord {
  id: string;
  monthly_salary: string;
  car_provided: boolean;
  car_monthly_cost: string | null;
  benefits: SalaryBenefit[];
  note: string | null;
  effective_from: string;
  /** Salary + car + benefits, computed by the server. */
  total_monthly_cost: string;
}

export interface SalaryListItem {
  employee_id: string;
  full_name: string;
  role: string;
  /** Null until the owner enters one: the screen says "טרם הוזן". */
  salary: SalaryRecord | null;
}

export interface SalaryList {
  items: SalaryListItem[];
  /** The staff's monthly cost over the records in force, computed by the server. */
  monthly_total: string;
}

export async function listSalaries(
  client: ApiClient,
  options: RequestOptions = {},
): Promise<SalaryList> {
  const response = await client.get<SalaryList>('/salaries', options);
  return response.data;
}

export interface SalaryHistory {
  employee: { id: string; full_name: string; role: string };
  /** Newest first. Nothing is ever edited or deleted. */
  records: SalaryRecord[];
}

export async function getSalaryHistory(
  client: ApiClient,
  employeeId: string,
  options: RequestOptions = {},
): Promise<SalaryHistory> {
  const response = await client.get<SalaryHistory>(`/salaries/${employeeId}`, options);
  return response.data;
}

export interface RecordSalaryBody {
  employee_id: string;
  monthly_salary: string;
  car_provided: boolean;
  car_monthly_cost?: string | null;
  benefits?: SalaryBenefit[];
  note?: string | null;
  effective_from: string;
  client_change_id?: string | null;
}

export async function recordSalary(
  client: ApiClient,
  body: RecordSalaryBody,
  options: RequestOptions = {},
): Promise<SalaryRecord> {
  const response = await client.post<SalaryRecord>('/salaries', body, options);
  return response.data;
}
