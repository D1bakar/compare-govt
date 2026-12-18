// Shared types for the server and the browser client.

export type SourceStatus = 'live' | 'error' | 'pending';
export type SourceFormat = 'auto' | 'json' | 'csv' | 'tsv';
export type PaginationMode = 'none' | 'socrata' | 'ckan' | 'offset';
export type ChangeType = 'added' | 'modified' | 'removed';
export type Severity = 'high' | 'medium' | 'low';
export type AlertChannel = 'webhook' | 'log';

export interface Source {
  id: string;
  name: string;
  agency: string;
  jurisdiction: string;
  category: string;
  description: string;
  url: string;
  homepage: string;
  color: string;
  glyph: string;
  parser: string;
  format: SourceFormat;
  paginationMode: PaginationMode;
  maxRecords: number;
  itemsPath: string | null;
  idField: string | null;
  titleField: string | null;
  ignoredFields: string[];
  license: string;
  paused: boolean;
  intervalMinutes: number;
  builtin: boolean;
  status: SourceStatus;
  lastCheckedAt: string | null;
  lastChangedAt: string | null;
  nextCheckAt: string | null;
  lastError: string | null;
  lastResult: string | null;
  createdAt: string;
}

export interface DailyActivity {
  date: string;
  added: number;
  modified: number;
  removed: number;
  total: number;
}

export interface SchemaChange {
  addedColumns: string[];
  removedColumns: string[];
}

export interface SourceSummary extends Source {
  snapshotCount: number;
  changeCount: number;
  recordCount: number;
  changeDays: DailyActivity[];
  count30d: number;
  backfilled: boolean;
  alertCount: number;
}

export interface SourceDetail {
  source: SourceSummary;
  snapshots: SnapshotMeta[];
  changes: ChangeEvent[];
  latestRecords: NormalizedRecord[];
  latestTotalRecords: number;
}

export interface SnapshotMeta {
  id: number;
  sourceId: string;
  version: number;
  capturedAt: string;
  contentHash: string;
  rawHash: string | null;
  schemaHash: string | null;
  columns: string[];
  httpStatus: number | null;
  etag: string | null;
  lastModified: string | null;
  contentType: string | null;
  rawFormat: string;
  recordCount: number;
  kind: 'capture' | 'backfill';
  note: string | null;
  rawBytes: number;
  added: number;
  removed: number;
  modified: number;
  totalChanges: number;
  prevSnapshotId: number | null;
  sourceName?: string;
  sourceGlyph?: string;
  sourceColor?: string;
  sourceCategory?: string;
}

export interface SnapshotDetail extends SnapshotMeta {
  records: NormalizedRecord[];
  rawText: string;
  rawTruncated: boolean;
  source: Source;
}

export interface ProvenanceManifest {
  manifestVersion: string;
  generatedAt: string;
  snapshotId: number;
  version: number;
  source: {
    id: string;
    name: string;
    agency: string;
    jurisdiction: string;
    license: string;
    url: string;
    homepage: string;
  };
  fetch: {
    capturedAt: string;
    kind: 'capture' | 'backfill';
    httpStatus: number | null;
    contentType: string | null;
    etag: string | null;
    lastModified: string | null;
    rawFormat: string;
    rawBytes: number;
    rawSha256: string | null;
  };
  normalized: {
    recordCount: number;
    recordsSha256: string;
    schemaSha256: string | null;
    columns: string[];
  };
}

export interface NormalizedRecord {
  id: string;
  title: string;
  fields: Record<string, string>;
  order?: number;
}

export interface FieldDiff {
  field: string;
  before: string | null;
  after: string | null;
}

export interface DiffItem {
  id: string;
  type: ChangeType;
  title: string;
  fields: FieldDiff[];
}

export interface ChangeEvent {
  id: number;
  sourceId: string;
  sourceName: string;
  sourceGlyph: string;
  sourceColor: string;
  sourceCategory: string;
  fromSnapshotId: number;
  toSnapshotId: number;
  fromVersion: number;
  toVersion: number;
  detectedAt: string;
  added: number;
  removed: number;
  modified: number;
  total: number;
  severity: Severity;
  headline: string;
  backfilled: boolean;
  schemaChanges: SchemaChange;
  items: DiffItem[];
}

export interface OverviewData {
  generatedAt: string;
  nextSweepAt: string | null;
  totals: {
    sources: number;
    healthySources: number;
    snapshots: number;
    changes: number;
    changes7d: number;
    changes24h: number;
    added: number;
    modified: number;
    removed: number;
    recordsTracked: number;
    storedBytes: number;
  };
  activity: DailyActivity[];
  recentChanges: ChangeEvent[];
  /** Compact source refs — the full SourceSummary list is on /api/sources. */
  sources: OverviewSourceRef[];
}

/** What the overview UI actually needs per source; avoids shipping full summaries. */
export interface OverviewSourceRef {
  id: string;
  name: string;
  status: SourceStatus;
  paused: boolean;
  glyph: string;
  color: string;
  jurisdiction: string;
  recordCount: number;
  snapshotCount: number;
  /** Change total for the current UTC day (drives the "changed today" pin). */
  todayChanges: number;
}

export interface CompareResult {
  source: SourceSummary;
  from: SnapshotMeta;
  to: SnapshotMeta;
  summary: { added: number; removed: number; modified: number; total: number };
  schemaChanges: SchemaChange;
  items: DiffItem[];
}

export interface OverviewResponse extends OverviewData {}

export interface CheckResult {
  sourceId: string;
  sourceName: string;
  result: 'changed' | 'unchanged' | 'error' | 'skipped';
  message: string;
  added?: number;
  modified?: number;
  removed?: number;
  changeId?: number;
  toSnapshotId?: number;
  fromSnapshotId?: number;
}

export interface CheckAllResult {
  results: CheckResult[];
  changed: number;
  unchanged: number;
  errors: number;
  finishedAt: string;
}

export interface AlertRule {
  id: number;
  sourceId: string;
  sourceName?: string;
  channel: AlertChannel;
  target: string;
  enabled: boolean;
  minSeverity: Severity;
  notifyOnSchema: boolean;
  ignoreRemovedOnly: boolean;
  createdAt: string;
  lastTriggeredAt: string | null;
  lastStatus: string | null;
  lastError: string | null;
}

export interface AlertDelivery {
  id: number;
  alertId: number;
  sourceId: string;
  changeId: number | null;
  channel: AlertChannel;
  target: string;
  deliveredAt: string;
  status: 'sent' | 'failed';
  httpStatus: number | null;
  error: string | null;
  summary: string;
}

export interface RecordSearchHit {
  snapshotId: number;
  sourceId: string;
  sourceName: string;
  sourceGlyph: string;
  sourceColor: string;
  version: number;
  capturedAt: string;
  recordId: string;
  recordTitle: string;
  matchedFields: { field: string; value: string }[];
}

export interface PaginatedRecordsResult {
  sourceId: string;
  version: number | null;
  total: number;
  filtered: number;
  page: number;
  limit: number;
  columns: string[];
  records: NormalizedRecord[];
}
