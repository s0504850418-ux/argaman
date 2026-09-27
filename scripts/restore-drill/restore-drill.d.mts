/** Types for restore-drill.mjs, for the unit tests that hold it to its rules. */

export const DUMPED_SCHEMAS: string[];

export interface DrillSource {
  kind: 'url' | 'staging';
  label: string;
  settings: {
    host: string;
    port: number;
    user: string;
    password: string;
    database: string;
    ssl: false | { rejectUnauthorized: boolean };
  };
}

export function sourceFromEnvironment(env?: Record<string, string | undefined>): DrillSource;

export interface DrillReport {
  label: string;
  release: string | null;
  startedAt: string;
  seconds: Partial<Record<'dump' | 'restore' | 'verify' | 'rollbackCheck' | 'total', number>>;
  checks: { name: string; ok: boolean; detail?: string }[];
  notes: string[];
  ok?: boolean;
  [key: string]: unknown;
}

export function runDrill(options?: {
  env?: Record<string, string | undefined>;
  log?: (line: string) => void;
}): Promise<DrillReport>;

export function renderReport(report: DrillReport): string;
