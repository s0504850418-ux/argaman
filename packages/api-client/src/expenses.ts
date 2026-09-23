import type { ApiClient, RequestOptions } from './client.ts';
import type { ListResult } from './resources.ts';

/**
 * Argaman's own costs, by hand or through the mandatory import flow.
 *
 * Doc 2 §12 makes the import a sequence of stages with a person in the middle:
 * upload, parse, validate, preview, errors, confirm, import. Each stage is a
 * separate call because each is a separate decision, and the confirmation
 * carries the row count from the preview so that saying yes means yes to one
 * specific file rather than to whatever is in storage by then.
 */

export interface ExpenseSummary {
  id: string;
  category_id: string;
  category_name: string;
  /** Business date. */
  date: string;
  /** Money, as a decimal string. */
  amount: string;
  description: string | null;
  source: string;
  import_batch_id: string | null;
  recorded_by_employee_id: string;
  created_at: string;
}

export interface ExpenseCategory {
  id: string;
  name: string;
  /** Retired categories are still listed: old expenses still point at them. */
  is_active: boolean;
}

export interface ListExpensesParams {
  category_id?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  source?: string | undefined;
  import_batch_id?: string | undefined;
  cursor?: string | null | undefined;
  limit?: number | undefined;
}

export async function listExpenses(
  client: ApiClient,
  params: ListExpensesParams = {},
  options: RequestOptions = {},
): Promise<ListResult<ExpenseSummary>> {
  const response = await client.get<{ items: ExpenseSummary[] }>('/expenses', {
    ...options,
    query: { ...params },
  });
  return { items: response.data.items, meta: response.meta };
}

export interface CreateExpenseBody {
  category_id: string;
  /** Business date. */
  date: string;
  /** Money, as a decimal string. */
  amount: string;
  description?: string | null;
  client_change_id?: string | null;
}

export async function createExpense(
  client: ApiClient,
  body: CreateExpenseBody,
  options: RequestOptions = {},
): Promise<ExpenseSummary> {
  const response = await client.post<ExpenseSummary>('/expenses', body, options);
  return response.data;
}

export interface ExpenseTotals {
  from: string | null;
  to: string | null;
  by_category: {
    category_id: string;
    category_name: string;
    total: string;
    expense_count: number;
  }[];
  total: string;
}

export async function getExpenseTotals(
  client: ApiClient,
  params: { from?: string | undefined; to?: string | undefined } = {},
  options: RequestOptions = {},
): Promise<ExpenseTotals> {
  const response = await client.get<ExpenseTotals>('/expenses/totals', {
    ...options,
    query: { ...params },
  });
  return response.data;
}

export async function listExpenseCategories(
  client: ApiClient,
  options: RequestOptions = {},
): Promise<ExpenseCategory[]> {
  const response = await client.get<{ items: ExpenseCategory[] }>('/expense-categories', options);
  return response.data.items;
}

export async function createExpenseCategory(
  client: ApiClient,
  body: { name: string; client_change_id?: string | null },
  options: RequestOptions = {},
): Promise<ExpenseCategory> {
  const response = await client.post<ExpenseCategory>('/expense-categories', body, options);
  return response.data;
}

export async function updateExpenseCategory(
  client: ApiClient,
  categoryId: string,
  body: { name?: string | null; is_active?: boolean | null },
  options: RequestOptions = {},
): Promise<ExpenseCategory> {
  const response = await client.patch<ExpenseCategory>(
    `/expense-categories/${categoryId}`,
    body,
    options,
  );
  return response.data;
}

// ---------------------------------------------------------------------------
// The import flow
// ---------------------------------------------------------------------------

/** One thing wrong with one line of a spreadsheet, in words for the uploader. */
export interface ImportRowError {
  /** 1-based including the header, so it matches what the person sees. */
  row: number;
  column: string;
  code: string;
  message: string;
}

export interface ImportBatch {
  id: string;
  status: string;
  original_file_name: string | null;
  row_count: number | null;
  /** `{ errors: ImportRowError[] }` once a parse has failed, otherwise null. */
  error_report: unknown;
  uploaded_by_employee_id: string;
  uploaded_at: string;
  confirmed_at: string | null;
  imported_at: string | null;
}

export interface StartedImport {
  batch_id: string;
  status: string;
  /** Derived server-side. A caller never names the path it writes to. */
  upload_path: string;
  /** Both null together when the deployment has no object store configured. */
  upload_url: string | null;
  upload_token: string | null;
}

export async function startExpenseImport(
  client: ApiClient,
  /*
   * `file_size_bytes` is required by the API's schema (shared-validation
   * `startExpenseImportSchema`). Leaving it out made every upload answer 422,
   * so the expense import could not be started from the web application at
   * all; the type did not say so, which is why nothing caught it.
   */
  body: {
    file_name: string;
    declared_mime_type: string;
    file_size_bytes: number;
    client_change_id?: string | null;
  },
  options: RequestOptions = {},
): Promise<StartedImport> {
  const response = await client.post<StartedImport>('/expenses/import', body, options);
  return response.data;
}

export async function listImportBatches(
  client: ApiClient,
  params: {
    status?: string | undefined;
    cursor?: string | null | undefined;
    limit?: number | undefined;
  } = {},
  options: RequestOptions = {},
): Promise<ListResult<ImportBatch>> {
  const response = await client.get<{ items: ImportBatch[] }>('/expenses/imports', {
    ...options,
    query: { ...params },
  });
  return { items: response.data.items, meta: response.meta };
}

export async function getImportBatch(
  client: ApiClient,
  batchId: string,
  options: RequestOptions = {},
): Promise<ImportBatch> {
  const response = await client.get<ImportBatch>(`/expenses/import/${batchId}`, options);
  return response.data;
}

export interface ParseResult {
  batch_id: string;
  status: string;
  row_count: number;
  error_count: number;
  /** The complete list. Every row is checked, not just up to the first failure. */
  errors: ImportRowError[];
}

export async function parseImportBatch(
  client: ApiClient,
  batchId: string,
  options: RequestOptions = {},
): Promise<ParseResult> {
  const response = await client.post<ParseResult>(`/expenses/import/${batchId}/parse`, {}, options);
  return response.data;
}

export interface PreviewRow {
  row: number;
  category_id: string;
  category_name: string;
  date: string;
  amount: string;
  description: string | null;
}

export interface PreviewResult extends ParseResult {
  /** Money, as a decimal string: the figure the confirming person agrees to. */
  total_amount: string;
  rows: PreviewRow[];
}

export async function previewImportBatch(
  client: ApiClient,
  batchId: string,
  options: RequestOptions = {},
): Promise<PreviewResult> {
  const response = await client.post<PreviewResult>(
    `/expenses/import/${batchId}/preview`,
    {},
    options,
  );
  return response.data;
}

export interface ConfirmResult {
  batch_id: string;
  status: string;
  rows_imported: number;
  /** Always zero: the import is all or nothing, so a partial result cannot exist. */
  rows_rejected: number;
  total_amount: string;
  confirmed_by_employee_id: string | null;
}

/**
 * Agreeing to one specific preview.
 *
 * The row count travels with the confirmation, so a file that changed between
 * the preview and the yes is refused rather than imported unseen.
 */
export async function confirmImportBatch(
  client: ApiClient,
  batchId: string,
  body: { expected_row_count: number; client_change_id?: string | null },
  options: RequestOptions = {},
): Promise<ConfirmResult> {
  const response = await client.post<ConfirmResult>(
    `/expenses/import/${batchId}/confirm`,
    body,
    options,
  );
  return response.data;
}
