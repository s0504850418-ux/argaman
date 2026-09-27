/**
 * Types for rollback-check.mjs, so the TypeScript suites can import the one
 * implementation the restore drill also runs.
 */
import type { Client } from 'pg';

export const REPO_ROOT: string;
export const MIGRATIONS_DIR: string;
export const ROLLBACKS_DIR: string;
export const ROLLBACK_CUTOFF_VERSION: string;
export const AWAITING_DOWN_SCRIPT: Readonly<Record<string, string>>;

export interface MigrationFile {
  file: string;
  filename: string;
  version: string | null;
  name: string | null;
}

export interface RollbackHeader {
  rollbackOf: string | null;
  policy: string | null;
  reason: string | null;
  losesColumns: string[];
  losesRowsWhere: string[];
  losesTables: string[];
  refusesWhen: string[];
}

export interface RollbackFile extends MigrationFile {
  sql: string;
  header: RollbackHeader;
}

export interface RollbackStep {
  migration: MigrationFile;
  rollback: RollbackFile;
}

export interface StoppedAt {
  version: string | null;
  reason: string;
}

export function listMigrations(directory?: string): MigrationFile[];
export function checkablePrefix(
  migrations: MigrationFile[],
  awaiting?: Readonly<Record<string, string>>,
): MigrationFile[];
export function parseRollbackHeader(sql: string): RollbackHeader;
export function listRollbacks(directory?: string): RollbackFile[];
export function rollbackPlan(input: {
  migrations: MigrationFile[];
  rollbacks: RollbackFile[];
  appliedVersions?: string[] | null;
}): { run: RollbackStep[]; stoppedAt: StoppedAt | null };

export interface FingerprintComponent {
  hash: string;
  count: number;
  lines: string[];
}

export interface SchemaFingerprint {
  hash: string;
  aclHash: string;
  components: Record<string, FingerprintComponent>;
}

export interface SchemaDifference {
  component: string;
  parenthesesOnly: boolean;
  onlyBefore: string[];
  onlyAfter: string[];
}

export interface DataFingerprint {
  hash: string;
  tables: Record<string, { count: number; hash: string; columns: string[] }>;
}

export interface DataDifference {
  table: string;
  before: { count: number; hash: string } | null;
  after: { count: number; hash: string } | null;
}

export interface DataFingerprintOptions {
  rows?: 'all' | 'kept' | 'lost';
  losesRowsWhere?: string[];
  excludeTables?: string[];
  excludeColumns?: string[];
  excludeVolatileDefaults?: boolean;
  onlyColumns?: Record<string, string[]> | null;
}

export function applicationSchemas(client: Client): Promise<string[]>;
export function schemaFingerprint(client: Client, schemas: string[]): Promise<SchemaFingerprint>;
export function diffFingerprints(
  before: SchemaFingerprint,
  after: SchemaFingerprint,
  sample?: number,
): SchemaDifference[];
export function dataFingerprint(
  client: Client,
  schemas: string[],
  options?: DataFingerprintOptions,
): Promise<DataFingerprint>;
export function diffData(
  before: Pick<DataFingerprint, 'tables'>,
  after: Pick<DataFingerprint, 'tables'>,
): DataDifference[];
export function withSessionSettings<T>(
  client: Client,
  settings: Record<string, string>,
  work: () => Promise<T>,
): Promise<T>;
export function countsOf(fingerprint: DataFingerprint): Record<string, number>;

export type DownUpStatus = 'passed' | 'refused' | 'nothing-to-check' | 'unknown-history' | 'failed';

export interface DownUpResult {
  status: DownUpStatus;
  k: number;
  versions: string[];
  planned?: string[];
  stoppedAt?: StoppedAt | null;
  unknownVersions?: string[];
  refused?: { version: string | null; message: string } | null;
  declaredLoss?: { columns: string[]; rowsWhere: string[]; tables: string[] };
  schema?: {
    equal: boolean;
    before: string;
    after: string;
    differences: SchemaDifference[];
    parenthesesOnly: string[];
  };
  keptData?: {
    equal: boolean;
    before: string;
    after: string;
    rows: number;
    differences: DataDifference[];
  };
  survivedDown?: { equal: boolean; differences: DataDifference[] } | null;
  lostRows?: { declared: string[]; before: number; after: number; identicalAfterUp: boolean };
  elapsedMs: number;
}

export function downUpCheck(
  client: Client,
  options?: {
    log?: (line: string) => void;
    migrations?: MigrationFile[];
    rollbacks?: RollbackFile[];
    schemas?: string[];
    parenthesesInsensitive?: boolean;
  },
): Promise<DownUpResult>;

export function assertLocalDatabase(connectionString: string): void;
