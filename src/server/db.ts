import { Database } from 'bun:sqlite';
import path from 'node:path';
import type {
  AlertChannel,
  AlertDelivery,
  AlertRule,
  ChangeEvent,
  DailyActivity,
  DiffItem,
  NormalizedRecord,
  PaginationMode,
  RecordSearchHit,
  SchemaChange,
  Severity,
  SnapshotMeta,
  Source,
  SourceDetail,
  SourceFormat,
  SourceSummary,
} from '../shared';
import { DATA_DIR, deleteSourceRawFiles, writeCompressedRawSnapshot } from './storage';

// OBS_DB_PATH overrides the database file location (used by the bench harness).
export const DB_PATH = process.env.OBS_DB_PATH
  ? path.resolve(process.env.OBS_DB_PATH)
  : path.join(DATA_DIR, 'observatory.db');
export const db = new Database(DB_PATH, { create: true });
db.run('PRAGMA journal_mode = WAL;');
db.run('PRAGMA synchronous = NORMAL;');
db.run('PRAGMA foreign_keys = ON;');

db.run(`
  CREATE TABLE IF NOT EXISTS sources (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    agency TEXT NOT NULL DEFAULT '',
    jurisdiction TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT 'Other',
    description TEXT NOT NULL DEFAULT '',
    url TEXT NOT NULL,
    homepage TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT '#56636D',
    glyph TEXT NOT NULL DEFAULT 'feed',
    parser TEXT NOT NULL DEFAULT 'generic',
    format TEXT NOT NULL DEFAULT 'auto',
    pagination_mode TEXT NOT NULL DEFAULT 'none',
    max_records INTEGER NOT NULL DEFAULT 500,
    items_path TEXT,
    id_field TEXT,
    title_field TEXT,
    ignored_fields_json TEXT NOT NULL DEFAULT '[]',
    license TEXT NOT NULL DEFAULT '',
    paused INTEGER NOT NULL DEFAULT 0,
    interval_minutes INTEGER NOT NULL DEFAULT 60,
    builtin INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending',
    last_checked_at TEXT,
    last_changed_at TEXT,
    next_check_at TEXT,
    last_error TEXT,
    last_result TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    captured_at TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    raw_hash TEXT,
    schema_hash TEXT,
    columns_json TEXT NOT NULL DEFAULT '[]',
    http_status INTEGER,
    etag TEXT,
    last_modified TEXT,
    content_type TEXT,
    raw_format TEXT NOT NULL DEFAULT 'json',
    raw_file_path TEXT,
    record_count INTEGER NOT NULL,
    kind TEXT NOT NULL DEFAULT 'capture',
    note TEXT,
    records_json TEXT NOT NULL,
    raw_json TEXT NOT NULL DEFAULT '',
    raw_bytes INTEGER NOT NULL DEFAULT 0,
    UNIQUE(source_id, version)
  );

  CREATE TABLE IF NOT EXISTS changes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
    from_snapshot_id INTEGER NOT NULL,
    to_snapshot_id INTEGER NOT NULL,
    detected_at TEXT NOT NULL,
    added INTEGER NOT NULL DEFAULT 0,
    removed INTEGER NOT NULL DEFAULT 0,
    modified INTEGER NOT NULL DEFAULT 0,
    total INTEGER NOT NULL DEFAULT 0,
    severity TEXT NOT NULL DEFAULT 'low',
    headline TEXT NOT NULL DEFAULT '',
    schema_changes_json TEXT NOT NULL DEFAULT '{"addedColumns":[],"removedColumns":[]}',
    items_json TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
    channel TEXT NOT NULL DEFAULT 'webhook',
    target TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    min_severity TEXT NOT NULL DEFAULT 'low',
    notify_on_schema INTEGER NOT NULL DEFAULT 1,
    ignore_removed_only INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    last_triggered_at TEXT,
    last_status TEXT,
    last_error TEXT
  );

  CREATE TABLE IF NOT EXISTS alert_deliveries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    alert_id INTEGER NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
    source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
    change_id INTEGER,
    channel TEXT NOT NULL,
    target TEXT NOT NULL DEFAULT '',
    delivered_at TEXT NOT NULL,
    status TEXT NOT NULL,
    http_status INTEGER,
    error TEXT,
    summary TEXT NOT NULL DEFAULT ''
  );

  CREATE INDEX IF NOT EXISTS idx_snapshots_source ON snapshots(source_id, version DESC);
  CREATE INDEX IF NOT EXISTS idx_snapshots_captured ON snapshots(source_id, captured_at DESC);
  -- Covering index for the archive-size aggregate (COUNT + SUM(raw_bytes)).
  -- raw_bytes sits AFTER records_json in the row, so it lives in overflow
  -- pages: a plain table scan reads every blob (~GBs) just to sum one int.
  -- Scanning this index answers the query without touching overflow pages.
  CREATE INDEX IF NOT EXISTS idx_snapshots_raw_bytes ON snapshots(raw_bytes);
  CREATE INDEX IF NOT EXISTS idx_changes_source ON changes(source_id, detected_at DESC);
  CREATE INDEX IF NOT EXISTS idx_changes_detected ON changes(detected_at DESC);
  CREATE INDEX IF NOT EXISTS idx_alerts_source ON alerts(source_id);
  CREATE INDEX IF NOT EXISTS idx_deliveries_source ON alert_deliveries(source_id, delivered_at DESC);
  CREATE INDEX IF NOT EXISTS idx_sources_due ON sources(next_check_at) WHERE paused = 0;
`);

function ensureColumn(table: string, column: string, definition: string): void {
  const existing = db.query(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!existing.some((col) => col.name === column)) {
    db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

// Idempotent upgrades for pre-existing observatory.db files.
ensureColumn('sources', 'format', "TEXT NOT NULL DEFAULT 'auto'");
ensureColumn('sources', 'pagination_mode', "TEXT NOT NULL DEFAULT 'none'");
ensureColumn('sources', 'max_records', 'INTEGER NOT NULL DEFAULT 500');
ensureColumn('sources', 'ignored_fields_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('sources', 'license', "TEXT NOT NULL DEFAULT ''");
ensureColumn('sources', 'paused', 'INTEGER NOT NULL DEFAULT 0');

ensureColumn('snapshots', 'raw_hash', 'TEXT');
ensureColumn('snapshots', 'schema_hash', 'TEXT');
ensureColumn('snapshots', 'columns_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('snapshots', 'http_status', 'INTEGER');
ensureColumn('snapshots', 'etag', 'TEXT');
ensureColumn('snapshots', 'last_modified', 'TEXT');
ensureColumn('snapshots', 'content_type', 'TEXT');
ensureColumn('snapshots', 'raw_format', "TEXT NOT NULL DEFAULT 'json'");
ensureColumn('snapshots', 'raw_file_path', 'TEXT');

ensureColumn('changes', 'schema_changes_json', `TEXT NOT NULL DEFAULT '{"addedColumns":[],"removedColumns":[]}'`);

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapSource(row: any): Source {
  return {
    id: row.id,
    name: row.name,
    agency: row.agency,
    jurisdiction: row.jurisdiction,
    category: row.category,
    description: row.description,
    url: row.url,
    homepage: row.homepage,
    color: row.color,
    glyph: row.glyph,
    parser: row.parser,
    format: (row.format || 'auto') as SourceFormat,
    paginationMode: (row.pagination_mode || 'none') as PaginationMode,
    maxRecords: Number.isFinite(row.max_records) ? row.max_records : 500,
    itemsPath: row.items_path ?? null,
    idField: row.id_field ?? null,
    titleField: row.title_field ?? null,
    ignoredFields: safeJsonParse<string[]>(row.ignored_fields_json, []),
    license: row.license ?? '',
    paused: Boolean(row.paused),
    intervalMinutes: row.interval_minutes,
    builtin: Boolean(row.builtin),
    status: row.status,
    lastCheckedAt: row.last_checked_at ?? null,
    lastChangedAt: row.last_changed_at ?? null,
    nextCheckAt: row.next_check_at ?? null,
    lastError: row.last_error ?? null,
    lastResult: row.last_result ?? null,
    createdAt: row.created_at,
  };
}

export function listSources(): Source[] {
  return (db.query('SELECT * FROM sources ORDER BY builtin DESC, created_at ASC, rowid ASC').all() as any[]).map(mapSource);
}

/** Sources due for a check, served by the partial index on (next_check_at). */
export function listDueSources(now: string): Source[] {
  return (
    db
      .query('SELECT * FROM sources WHERE paused = 0 AND (next_check_at IS NULL OR next_check_at <= ?) ORDER BY next_check_at ASC')
      .all(now) as any[]
  ).map(mapSource);
}

export function getSource(id: string): Source | null {
  const row = db.query('SELECT * FROM sources WHERE id = ?').get(id) as any;
  return row ? mapSource(row) : null;
}

export function insertSource(source: Source): void {
  db.query(
    `INSERT INTO sources (
      id, name, agency, jurisdiction, category, description, url, homepage, color, glyph, parser,
      format, pagination_mode, max_records, items_path, id_field, title_field, ignored_fields_json,
      license, paused, interval_minutes, builtin, status, last_checked_at,
      last_changed_at, next_check_at, last_error, last_result, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    source.id,
    source.name,
    source.agency,
    source.jurisdiction,
    source.category,
    source.description,
    source.url,
    source.homepage,
    source.color,
    source.glyph,
    source.parser,
    source.format,
    source.paginationMode,
    source.maxRecords,
    source.itemsPath,
    source.idField,
    source.titleField,
    JSON.stringify(source.ignoredFields),
    source.license,
    source.paused ? 1 : 0,
    source.intervalMinutes,
    source.builtin ? 1 : 0,
    source.status,
    source.lastCheckedAt,
    source.lastChangedAt,
    source.nextCheckAt,
    source.lastError,
    source.lastResult,
    source.createdAt,
  );
}

const SOURCE_PATCH_COLUMNS: Record<string, { col: string; encode?: (v: unknown) => unknown }> = {
  name: { col: 'name' },
  agency: { col: 'agency' },
  jurisdiction: { col: 'jurisdiction' },
  category: { col: 'category' },
  description: { col: 'description' },
  url: { col: 'url' },
  homepage: { col: 'homepage' },
  color: { col: 'color' },
  glyph: { col: 'glyph' },
  format: { col: 'format' },
  paginationMode: { col: 'pagination_mode' },
  maxRecords: { col: 'max_records' },
  itemsPath: { col: 'items_path' },
  idField: { col: 'id_field' },
  titleField: { col: 'title_field' },
  ignoredFields: { col: 'ignored_fields_json', encode: (v) => JSON.stringify(Array.isArray(v) ? v : []) },
  license: { col: 'license' },
  paused: { col: 'paused', encode: (v) => (v ? 1 : 0) },
  status: { col: 'status' },
  lastCheckedAt: { col: 'last_checked_at' },
  lastChangedAt: { col: 'last_changed_at' },
  nextCheckAt: { col: 'next_check_at' },
  lastError: { col: 'last_error' },
  lastResult: { col: 'last_result' },
  intervalMinutes: { col: 'interval_minutes' },
};

export function updateSource(id: string, patch: Partial<Source>): void {
  const sets: string[] = [];
  const values: any[] = [];
  for (const [key, spec] of Object.entries(SOURCE_PATCH_COLUMNS)) {
    if (key in patch) {
      sets.push(`${spec.col} = ?`);
      const rawVal = (patch as any)[key];
      values.push(spec.encode ? spec.encode(rawVal) : (rawVal ?? null));
    }
  }
  if (sets.length === 0) return;
  values.push(id);
  db.query(`UPDATE sources SET ${sets.join(', ')} WHERE id = ?`).run(...values);
}

export function deleteSourceRecord(id: string): boolean {
  const info = db.query('DELETE FROM sources WHERE id = ?').run(id);
  if (info.changes > 0) {
    deleteSourceRawFiles(id);
    return true;
  }
  return false;
}

// ---------- Snapshots ----------

export interface SnapshotRow {
  id: number;
  source_id: string;
  version: number;
  captured_at: string;
  content_hash: string;
  raw_hash: string | null;
  schema_hash: string | null;
  columns_json: string;
  http_status: number | null;
  etag: string | null;
  last_modified: string | null;
  content_type: string | null;
  raw_format: string;
  raw_file_path: string | null;
  record_count: number;
  kind: 'capture' | 'backfill';
  note: string | null;
  records_json: string;
  raw_json: string;
  raw_bytes: number;
}

function mapSnapshotMeta(row: any): SnapshotMeta {
  return {
    id: row.id,
    sourceId: row.source_id,
    version: row.version,
    capturedAt: row.captured_at,
    contentHash: row.content_hash,
    rawHash: row.raw_hash ?? null,
    schemaHash: row.schema_hash ?? null,
    columns: safeJsonParse<string[]>(row.columns_json, []),
    httpStatus: row.http_status ?? null,
    etag: row.etag ?? null,
    lastModified: row.last_modified ?? null,
    contentType: row.content_type ?? null,
    rawFormat: row.raw_format || 'json',
    recordCount: row.record_count,
    kind: row.kind,
    note: row.note ?? null,
    rawBytes: row.raw_bytes,
    added: row.added ?? 0,
    removed: row.removed ?? 0,
    modified: row.modified ?? 0,
    totalChanges: row.total ?? 0,
    prevSnapshotId: row.prev_snapshot_id ?? null,
    sourceName: row.source_name,
    sourceGlyph: row.source_glyph,
    sourceColor: row.source_color,
    sourceCategory: row.source_category,
  };
}

const SNAPSHOT_META_SELECT = `
  SELECT s.id, s.source_id, s.version, s.captured_at, s.content_hash, s.raw_hash, s.schema_hash, s.columns_json,
         s.http_status, s.etag, s.last_modified, s.content_type, s.raw_format,
         s.record_count, s.kind, s.note, s.raw_bytes,
         COALESCE(c.added, 0) AS added, COALESCE(c.removed, 0) AS removed,
         COALESCE(c.modified, 0) AS modified, COALESCE(c.total, 0) AS total, c.from_snapshot_id AS prev_snapshot_id,
         src.name AS source_name, src.glyph AS source_glyph, src.color AS source_color, src.category AS source_category
  FROM snapshots s
  JOIN sources src ON src.id = s.source_id
  LEFT JOIN changes c ON c.to_snapshot_id = s.id
`;

export function listSnapshotsForSource(sourceId: string): SnapshotMeta[] {
  const rows = db
    .query(`${SNAPSHOT_META_SELECT} WHERE s.source_id = ? ORDER BY s.version DESC`)
    .all(sourceId) as any[];
  return rows.map(mapSnapshotMeta);
}

export function listAllSnapshots(sourceId?: string): SnapshotMeta[] {
  const rows = sourceId
    ? (db.query(`${SNAPSHOT_META_SELECT} WHERE s.source_id = ? ORDER BY s.captured_at DESC, s.id DESC`).all(sourceId) as any[])
    : (db.query(`${SNAPSHOT_META_SELECT} ORDER BY s.captured_at DESC, s.id DESC`).all() as any[]);
  return rows.map(mapSnapshotMeta);
}

export function getSnapshotRow(id: number): SnapshotRow | null {
  const row = db.query('SELECT * FROM snapshots WHERE id = ?').get(id) as any;
  return row ? (row as SnapshotRow) : null;
}

export function getLatestSnapshotRow(sourceId: string): SnapshotRow | null {
  const row = db.query('SELECT * FROM snapshots WHERE source_id = ? ORDER BY version DESC LIMIT 1').get(sourceId) as any;
  return row ? (row as SnapshotRow) : null;
}

export function snapshotCount(sourceId: string): number {
  const row = db.query('SELECT COUNT(*) AS n FROM snapshots WHERE source_id = ?').get(sourceId) as any;
  return row?.n ?? 0;
}

export function insertSnapshot(input: {
  sourceId: string;
  capturedAt: string;
  contentHash: string;
  rawHash?: string | null;
  schemaHash?: string | null;
  columns?: string[];
  httpStatus?: number | null;
  etag?: string | null;
  lastModified?: string | null;
  contentType?: string | null;
  rawFormat?: string;
  recordCount: number;
  kind: 'capture' | 'backfill';
  note: string | null;
  records: NormalizedRecord[];
  rawText: string;
}): { id: number; version: number } {
  const max = db.query('SELECT COALESCE(MAX(version), 0) AS v FROM snapshots WHERE source_id = ?').get(input.sourceId) as any;
  const version = (max?.v ?? 0) + 1;
  const rawFormat = input.rawFormat || 'json';
  const rawBytes = Buffer.byteLength(input.rawText, 'utf8');
  const { relativePath } = writeCompressedRawSnapshot(input.sourceId, version, rawFormat, input.rawText);

  const result = db
    .query(
      `INSERT INTO snapshots (
        source_id, version, captured_at, content_hash, raw_hash, schema_hash, columns_json,
        http_status, etag, last_modified, content_type, raw_format, raw_file_path,
        record_count, kind, note, records_json, raw_json, raw_bytes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.sourceId,
      version,
      input.capturedAt,
      input.contentHash,
      input.rawHash ?? null,
      input.schemaHash ?? null,
      JSON.stringify(input.columns ?? []),
      input.httpStatus ?? null,
      input.etag ?? null,
      input.lastModified ?? null,
      input.contentType ?? null,
      rawFormat,
      relativePath,
      input.recordCount,
      input.kind,
      input.note,
      JSON.stringify(input.records),
      '',
      rawBytes,
    );
  return { id: Number(result.lastInsertRowid), version };
}

// ---------- Changes ----------

const CHANGE_SELECT = `
  SELECT c.id, c.source_id, c.from_snapshot_id, c.to_snapshot_id, c.detected_at,
         c.added, c.removed, c.modified, c.total, c.severity, c.headline, c.schema_changes_json, c.items_json,
         src.name AS source_name, src.glyph AS source_glyph, src.color AS source_color, src.category AS source_category,
         f.version AS from_version, t.version AS to_version, t.kind AS to_kind
  FROM changes c
  JOIN sources src ON src.id = c.source_id
  JOIN snapshots f ON f.id = c.from_snapshot_id
  JOIN snapshots t ON t.id = c.to_snapshot_id
`;

function mapChange(row: any): ChangeEvent {
  return {
    id: row.id,
    sourceId: row.source_id,
    sourceName: row.source_name,
    sourceGlyph: row.source_glyph,
    sourceColor: row.source_color,
    sourceCategory: row.source_category,
    fromSnapshotId: row.from_snapshot_id,
    toSnapshotId: row.to_snapshot_id,
    fromVersion: row.from_version,
    toVersion: row.to_version,
    detectedAt: row.detected_at,
    added: row.added,
    removed: row.removed,
    modified: row.modified,
    total: row.total,
    severity: row.severity as Severity,
    headline: row.headline,
    backfilled: row.to_kind === 'backfill',
    schemaChanges: safeJsonParse<SchemaChange>(row.schema_changes_json, { addedColumns: [], removedColumns: [] }),
    items: safeJsonParse<DiffItem[]>(row.items_json, []),
  };
}

export function listChanges(options: { sourceId?: string; limit?: number } = {}): ChangeEvent[] {
  const limit = Math.min(Math.max(options.limit ?? 200, 1), 500);
  const rows = options.sourceId
    ? (db.query(`${CHANGE_SELECT} WHERE c.source_id = ? ORDER BY c.detected_at DESC, c.id DESC LIMIT ?`).all(options.sourceId, limit) as any[])
    : (db.query(`${CHANGE_SELECT} ORDER BY c.detected_at DESC, c.id DESC LIMIT ?`).all(limit) as any[]);
  return rows.map(mapChange);
}

export function getChange(id: number): ChangeEvent | null {
  const row = db.query(`${CHANGE_SELECT} WHERE c.id = ?`).get(id) as any;
  return row ? mapChange(row) : null;
}

export function insertChange(input: {
  sourceId: string;
  fromSnapshotId: number;
  toSnapshotId: number;
  detectedAt: string;
  added: number;
  removed: number;
  modified: number;
  total: number;
  severity: Severity;
  headline: string;
  schemaChanges?: SchemaChange;
  items: DiffItem[];
}): number {
  const result = db
    .query(
      `INSERT INTO changes (
        source_id, from_snapshot_id, to_snapshot_id, detected_at,
        added, removed, modified, total, severity, headline, schema_changes_json, items_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.sourceId,
      input.fromSnapshotId,
      input.toSnapshotId,
      input.detectedAt,
      input.added,
      input.removed,
      input.modified,
      input.total,
      input.severity,
      input.headline,
      JSON.stringify(input.schemaChanges ?? { addedColumns: [], removedColumns: [] }),
      JSON.stringify(input.items),
    );
  return Number(result.lastInsertRowid);
}

// ---------- Alerts & Deliveries ----------

function mapAlert(row: any): AlertRule {
  return {
    id: row.id,
    sourceId: row.source_id,
    sourceName: row.source_name,
    channel: (row.channel || 'webhook') as AlertChannel,
    target: row.target ?? '',
    enabled: Boolean(row.enabled),
    minSeverity: (row.min_severity || 'low') as Severity,
    notifyOnSchema: Boolean(row.notify_on_schema),
    ignoreRemovedOnly: Boolean(row.ignore_removed_only),
    createdAt: row.created_at,
    lastTriggeredAt: row.last_triggered_at ?? null,
    lastStatus: row.last_status ?? null,
    lastError: row.last_error ?? null,
  };
}

export function listAlerts(sourceId?: string): AlertRule[] {
  const sql = `
    SELECT a.*, s.name AS source_name
    FROM alerts a
    JOIN sources s ON s.id = a.source_id
    ${sourceId ? 'WHERE a.source_id = ?' : ''}
    ORDER BY a.created_at DESC, a.id DESC
  `;
  const rows = sourceId ? (db.query(sql).all(sourceId) as any[]) : (db.query(sql).all() as any[]);
  return rows.map(mapAlert);
}

export function getAlert(id: number): AlertRule | null {
  const row = db
    .query('SELECT a.*, s.name AS source_name FROM alerts a JOIN sources s ON s.id = a.source_id WHERE a.id = ?')
    .get(id) as any;
  return row ? mapAlert(row) : null;
}

export function insertAlert(input: {
  sourceId: string;
  channel: AlertChannel;
  target: string;
  enabled: boolean;
  minSeverity: Severity;
  notifyOnSchema: boolean;
  ignoreRemovedOnly: boolean;
  createdAt: string;
}): number {
  const result = db
    .query(
      `INSERT INTO alerts (source_id, channel, target, enabled, min_severity, notify_on_schema, ignore_removed_only, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.sourceId,
      input.channel,
      input.target,
      input.enabled ? 1 : 0,
      input.minSeverity,
      input.notifyOnSchema ? 1 : 0,
      input.ignoreRemovedOnly ? 1 : 0,
      input.createdAt,
    );
  return Number(result.lastInsertRowid);
}

export function updateAlert(
  id: number,
  patch: Partial<{
    enabled: boolean;
    minSeverity: Severity;
    notifyOnSchema: boolean;
    ignoreRemovedOnly: boolean;
    target: string;
    lastTriggeredAt: string | null;
    lastStatus: string | null;
    lastError: string | null;
  }>,
): void {
  const sets: string[] = [];
  const values: any[] = [];
  if ('enabled' in patch) {
    sets.push('enabled = ?');
    values.push(patch.enabled ? 1 : 0);
  }
  if ('minSeverity' in patch) {
    sets.push('min_severity = ?');
    values.push(patch.minSeverity);
  }
  if ('notifyOnSchema' in patch) {
    sets.push('notify_on_schema = ?');
    values.push(patch.notifyOnSchema ? 1 : 0);
  }
  if ('ignoreRemovedOnly' in patch) {
    sets.push('ignore_removed_only = ?');
    values.push(patch.ignoreRemovedOnly ? 1 : 0);
  }
  if ('target' in patch) {
    sets.push('target = ?');
    values.push(patch.target ?? '');
  }
  if ('lastTriggeredAt' in patch) {
    sets.push('last_triggered_at = ?');
    values.push(patch.lastTriggeredAt ?? null);
  }
  if ('lastStatus' in patch) {
    sets.push('last_status = ?');
    values.push(patch.lastStatus ?? null);
  }
  if ('lastError' in patch) {
    sets.push('last_error = ?');
    values.push(patch.lastError ?? null);
  }
  if (sets.length === 0) return;
  values.push(id);
  db.query(`UPDATE alerts SET ${sets.join(', ')} WHERE id = ?`).run(...values);
}

export function deleteAlert(id: number): boolean {
  return db.query('DELETE FROM alerts WHERE id = ?').run(id).changes > 0;
}

export function insertAlertDelivery(input: {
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
}): number {
  const result = db
    .query(
      `INSERT INTO alert_deliveries (alert_id, source_id, change_id, channel, target, delivered_at, status, http_status, error, summary)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.alertId,
      input.sourceId,
      input.changeId,
      input.channel,
      input.target,
      input.deliveredAt,
      input.status,
      input.httpStatus,
      input.error,
      input.summary,
    );
  return Number(result.lastInsertRowid);
}

export function listAlertDeliveries(options: { sourceId?: string; limit?: number } = {}): AlertDelivery[] {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const rows = options.sourceId
    ? (db
        .query('SELECT * FROM alert_deliveries WHERE source_id = ? ORDER BY delivered_at DESC, id DESC LIMIT ?')
        .all(options.sourceId, limit) as any[])
    : (db.query('SELECT * FROM alert_deliveries ORDER BY delivered_at DESC, id DESC LIMIT ?').all(limit) as any[]);
  return rows.map((row) => ({
    id: row.id,
    alertId: row.alert_id,
    sourceId: row.source_id,
    changeId: row.change_id ?? null,
    channel: row.channel as AlertChannel,
    target: row.target,
    deliveredAt: row.delivered_at,
    status: row.status,
    httpStatus: row.http_status ?? null,
    error: row.error ?? null,
    summary: row.summary ?? '',
  }));
}

// ---------- Activity, Summaries, Pagination & Global Search ----------

function utcDayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function dayKeys(days: number, now = new Date()): string[] {
  const keys: string[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
    keys.push(utcDayKey(d));
  }
  return keys;
}

function dailySeries(rows: any[], days: number, now = new Date()): DailyActivity[] {
  const map = new Map<string, { added: number; modified: number; removed: number }>();
  for (const row of rows) {
    map.set(row.day, { added: row.added ?? 0, modified: row.modified ?? 0, removed: row.removed ?? 0 });
  }
  return dayKeys(days, now).map((date) => {
    const item = map.get(date) ?? { added: 0, modified: 0, removed: 0 };
    return { date, ...item, total: item.added + item.modified + item.removed };
  });
}

export function summarizeSource(source: Source, now = new Date()): SourceSummary {
  const days = 14;
  const keys = dayKeys(days, now);
  const rows = db
    .query(
      `SELECT substr(detected_at, 1, 10) AS day, SUM(added) AS added, SUM(modified) AS modified, SUM(removed) AS removed
       FROM changes WHERE source_id = ? AND detected_at >= ? GROUP BY day`,
    )
    .all(source.id, `${keys[0]}T00:00:00.000Z`) as any[];
  const snaps = db.query('SELECT COUNT(*) AS n FROM snapshots WHERE source_id = ?').get(source.id) as any;
  const latest = db.query('SELECT record_count FROM snapshots WHERE source_id = ? ORDER BY version DESC LIMIT 1').get(source.id) as any;
  const changes = db.query('SELECT COUNT(*) AS n FROM changes WHERE source_id = ?').get(source.id) as any;
  const monthAgo = new Date(now.getTime() - 30 * 86400000).toISOString();
  const month = db.query('SELECT COUNT(*) AS n FROM changes WHERE source_id = ? AND detected_at >= ?').get(source.id, monthAgo) as any;
  const backfill = db.query("SELECT COUNT(*) AS n FROM snapshots WHERE source_id = ? AND kind = 'backfill'").get(source.id) as any;
  const alerts = db.query('SELECT COUNT(*) AS n FROM alerts WHERE source_id = ? AND enabled = 1').get(source.id) as any;

  return {
    ...source,
    snapshotCount: snaps?.n ?? 0,
    changeCount: changes?.n ?? 0,
    recordCount: latest?.record_count ?? 0,
    changeDays: dailySeries(rows, days, now),
    count30d: month?.n ?? 0,
    backfilled: (backfill?.n ?? 0) > 0,
    alertCount: alerts?.n ?? 0,
  };
}

export function listSourceSummaries(now = new Date()): SourceSummary[] {
  // Constant query count (5 grouped queries) regardless of source count;
  // the previous implementation ran ~7 queries per source.
  const days = 14;
  const keys = dayKeys(days, now);
  const since = `${keys[0]}T00:00:00.000Z`;
  const monthAgo = new Date(now.getTime() - 30 * 86400000).toISOString();

  const snapshotCounts = new Map<string, { n: number; backfill: number }>();
  const snapRows = db
    .query(
      `SELECT source_id, COUNT(*) AS n, SUM(CASE WHEN kind = 'backfill' THEN 1 ELSE 0 END) AS backfill
       FROM snapshots GROUP BY source_id`,
    )
    .all() as any[];
  for (const row of snapRows) snapshotCounts.set(row.source_id, { n: row.n, backfill: row.backfill ?? 0 });

  const latestCounts = new Map<string, number>();
  const latestRows = db
    .query(
      `WITH latest AS (SELECT source_id, MAX(version) AS v FROM snapshots GROUP BY source_id)
       SELECT s.source_id AS source_id, s.record_count AS record_count
       FROM snapshots s JOIN latest l ON l.source_id = s.source_id AND l.v = s.version`,
    )
    .all() as any[];
  for (const row of latestRows) latestCounts.set(row.source_id, row.record_count ?? 0);

  const changeCounts = new Map<string, { n: number; n30: number }>();
  const changeRows = db
    .query(
      `SELECT source_id, COUNT(*) AS n, SUM(CASE WHEN detected_at >= ? THEN 1 ELSE 0 END) AS n30
       FROM changes GROUP BY source_id`,
    )
    .all(monthAgo) as any[];
  for (const row of changeRows) changeCounts.set(row.source_id, { n: row.n, n30: row.n30 ?? 0 });

  const dayRows = new Map<string, any[]>();
  const activityRows = db
    .query(
      `SELECT source_id, substr(detected_at, 1, 10) AS day,
              SUM(added) AS added, SUM(modified) AS modified, SUM(removed) AS removed
       FROM changes WHERE detected_at >= ? GROUP BY source_id, day`,
    )
    .all(since) as any[];
  for (const row of activityRows) {
    const list = dayRows.get(row.source_id);
    if (list) list.push(row);
    else dayRows.set(row.source_id, [row]);
  }

  const alertCounts = new Map<string, number>();
  const alertRows = db.query('SELECT source_id, COUNT(*) AS n FROM alerts WHERE enabled = 1 GROUP BY source_id').all() as any[];
  for (const row of alertRows) alertCounts.set(row.source_id, row.n);

  return listSources().map((source) => {
    const snaps = snapshotCounts.get(source.id);
    const changes = changeCounts.get(source.id);
    return {
      ...source,
      snapshotCount: snaps?.n ?? 0,
      changeCount: changes?.n ?? 0,
      recordCount: latestCounts.get(source.id) ?? 0,
      changeDays: dailySeries(dayRows.get(source.id) ?? [], days, now),
      count30d: changes?.n30 ?? 0,
      backfilled: (snaps?.backfill ?? 0) > 0,
      alertCount: alertCounts.get(source.id) ?? 0,
    };
  });
}

export function getSourceDetail(sourceId: string): SourceDetail | null {
  const source = getSource(sourceId);
  if (!source) return null;
  const summary = summarizeSource(source);
  const snapshots = listSnapshotsForSource(sourceId);
  const changes = listChanges({ sourceId, limit: 100 });
  const latest = getLatestSnapshotRow(sourceId);
  let allRecords: NormalizedRecord[] = [];
  if (latest) {
    allRecords = safeJsonParse<NormalizedRecord[]>(latest.records_json, []);
  }
  return {
    source: summary,
    snapshots,
    changes,
    latestRecords: allRecords.slice(0, 50),
    latestTotalRecords: allRecords.length,
  };
}

export function searchSourceLatestRecords(
  sourceId: string,
  options: { q?: string; page?: number; limit?: number } = {},
): {
  sourceId: string;
  version: number | null;
  total: number;
  filtered: number;
  page: number;
  limit: number;
  columns: string[];
  records: NormalizedRecord[];
} {
  const latest = getLatestSnapshotRow(sourceId);
  const page = Math.max(1, Math.floor(options.page ?? 1));
  const limit = Math.min(100, Math.max(1, Math.floor(options.limit ?? 25)));
  if (!latest) {
    return { sourceId, version: null, total: 0, filtered: 0, page, limit, columns: [], records: [] };
  }
  const all = safeJsonParse<NormalizedRecord[]>(latest.records_json, []);
  const columns = safeJsonParse<string[]>(latest.columns_json, []);
  const q = (options.q ?? '').trim().toLowerCase();
  const matched = q
    ? all.filter((record) => {
        if (record.title.toLowerCase().includes(q) || record.id.toLowerCase().includes(q)) return true;
        return Object.values(record.fields).some((value) => value.toLowerCase().includes(q));
      })
    : all;
  const offset = (page - 1) * limit;
  return {
    sourceId,
    version: latest.version,
    total: all.length,
    filtered: matched.length,
    page,
    limit,
    columns,
    records: matched.slice(offset, offset + limit),
  };
}

export function searchHistoricalRecords(
  queryText: string,
  options: { sourceId?: string; limit?: number } = {},
): RecordSearchHit[] {
  const q = queryText.trim().toLowerCase();
  if (!q) return [];
  const limit = Math.min(100, Math.max(1, Math.floor(options.limit ?? 40)));

  const sql = `
    SELECT s.id, s.source_id, s.version, s.captured_at, s.records_json,
           src.name AS source_name, src.glyph AS source_glyph, src.color AS source_color
    FROM snapshots s
    JOIN sources src ON src.id = s.source_id
    ${options.sourceId ? 'WHERE s.source_id = ?' : ''}
    ORDER BY s.captured_at DESC, s.id DESC
    LIMIT 250
  `;
  const rows = options.sourceId ? (db.query(sql).all(options.sourceId) as any[]) : (db.query(sql).all() as any[]);
  const hits: RecordSearchHit[] = [];

  for (const row of rows) {
    if (hits.length >= limit) break;
    const records = safeJsonParse<NormalizedRecord[]>(row.records_json, []);
    for (const record of records) {
      if (hits.length >= limit) break;
      const matchedFields: { field: string; value: string }[] = [];
      for (const [field, value] of Object.entries(record.fields)) {
        if (value.toLowerCase().includes(q) || field.toLowerCase().includes(q)) {
          matchedFields.push({ field, value });
        }
      }
      const titleOrId = record.title.toLowerCase().includes(q) || record.id.toLowerCase().includes(q);
      if (titleOrId || matchedFields.length > 0) {
        hits.push({
          snapshotId: row.id,
          sourceId: row.source_id,
          sourceName: row.source_name,
          sourceGlyph: row.source_glyph,
          sourceColor: row.source_color,
          version: row.version,
          capturedAt: row.captured_at,
          recordId: record.id,
          recordTitle: record.title,
          matchedFields: matchedFields.slice(0, 4),
        });
      }
    }
  }

  return hits;
}
