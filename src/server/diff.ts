import type {
  ChangeType,
  CompareResult,
  DiffItem,
  FieldDiff,
  NormalizedRecord,
  SchemaChange,
  Severity,
} from '../shared';
import { csvEscapeCell } from './security';

/** Deterministic JSON: object keys are sorted so equal content always hashes the same. */
export function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .filter((key) => obj[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonical(obj[key])}`)
    .join(',')}}`;
}

export function sha256(input: string | Uint8Array): string {
  return new Bun.CryptoHasher('sha256').update(input).digest('hex');
}

/** Hash only the records, sorted by id. Volatile envelope fields (timestamps, counts) do not count. */
export function recordsHash(records: NormalizedRecord[]): string {
  const sorted = [...records].sort((a, b) => a.id.localeCompare(b.id));
  return sha256(canonical(sorted.map((r) => ({ id: r.id, title: r.title, fields: r.fields }))));
}

/** Collect unique field names across normalized records in first-seen order. */
export function extractColumns(records: NormalizedRecord[], explicitColumns?: string[]): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  if (explicitColumns) {
    for (const col of explicitColumns) {
      if (col && !seen.has(col)) {
        seen.add(col);
        ordered.push(col);
      }
    }
  }
  for (const record of records) {
    for (const key of Object.keys(record.fields)) {
      if (!seen.has(key)) {
        seen.add(key);
        ordered.push(key);
      }
    }
  }
  return ordered;
}

export function computeSchemaHash(columns: string[]): string {
  const uniqueSorted = Array.from(new Set(columns)).sort();
  return sha256(JSON.stringify(uniqueSorted));
}

export function diffSchemas(beforeCols: string[], afterCols: string[]): SchemaChange {
  const beforeSet = new Set(beforeCols);
  const afterSet = new Set(afterCols);
  const addedColumns = afterCols.filter((col) => !beforeSet.has(col));
  const removedColumns = beforeCols.filter((col) => !afterSet.has(col));
  return { addedColumns, removedColumns };
}

export function hasSchemaChanges(schema: SchemaChange): boolean {
  return schema.addedColumns.length > 0 || schema.removedColumns.length > 0;
}

export function describeCounts(
  added: number,
  modified: number,
  removed: number,
  schemaChanges?: SchemaChange,
): string {
  const parts: string[] = [];
  if (added) parts.push(`${added} added`);
  if (modified) parts.push(`${modified} updated`);
  if (removed) parts.push(`${removed} removed`);
  if (schemaChanges) {
    if (schemaChanges.addedColumns.length > 0) {
      const n = schemaChanges.addedColumns.length;
      parts.push(`${n} column${n === 1 ? '' : 's'} added`);
    }
    if (schemaChanges.removedColumns.length > 0) {
      const n = schemaChanges.removedColumns.length;
      parts.push(`${n} column${n === 1 ? '' : 's'} removed`);
    }
  }
  return parts.join(' · ') || 'No changes';
}

function pickPreviewFields(fields: Record<string, string>): FieldDiff[] {
  const keys = Object.keys(fields).filter((key) => fields[key] !== '');
  const priority = keys.filter((key) => !/(_url|^url|^pdf|^html|^event_url|^petition_url)$/i.test(key));
  return (priority.length ? priority : keys).slice(0, 8).map((field) => ({
    field,
    before: null,
    after: fields[field],
  }));
}

export interface DiffResult {
  added: number;
  removed: number;
  modified: number;
  total: number;
  severity: Severity;
  headline: string;
  schemaChanges: SchemaChange;
  items: DiffItem[];
}

export function diffRecords(
  before: NormalizedRecord[],
  after: NormalizedRecord[],
  options: { beforeColumns?: string[]; afterColumns?: string[] } = {},
): DiffResult {
  const oldMap = new Map(before.map((record) => [record.id, record]));
  const newMap = new Map(after.map((record) => [record.id, record]));

  const modified: DiffItem[] = [];
  const removed: DiffItem[] = [];
  const added: DiffItem[] = [];

  for (const record of after) {
    const prev = oldMap.get(record.id);
    if (!prev) {
      const fields = pickPreviewFields(record.fields);
      added.push({ id: record.id, type: 'added', title: record.title, fields });
      continue;
    }

    const changes: FieldDiff[] = [];
    const keys: string[] = [...Object.keys(record.fields)];
    for (const key of Object.keys(prev.fields)) {
      if (!(key in record.fields)) keys.push(key);
    }
    for (const field of keys) {
      const a = prev.fields[field];
      const b = record.fields[field];
      if (a !== b) {
        changes.push({ field, before: a ?? null, after: b ?? null });
      }
    }
    if (changes.length > 0 || prev.title !== record.title) {
      if (prev.title !== record.title && !changes.some((c) => c.field === 'title')) {
        changes.unshift({ field: 'title', before: prev.title, after: record.title });
      }
      modified.push({ id: record.id, type: 'modified', title: record.title, fields: changes });
    }
  }

  for (const record of before) {
    if (!newMap.has(record.id)) {
      const preview = pickPreviewFields(record.fields).map((field) => ({
        field: field.field,
        before: field.after,
        after: null,
      }));
      removed.push({ id: record.id, type: 'removed', title: record.title, fields: preview });
    }
  }

  const beforeCols = options.beforeColumns?.length ? options.beforeColumns : extractColumns(before);
  const afterCols = options.afterColumns?.length ? options.afterColumns : extractColumns(after);
  const schemaChanges = diffSchemas(beforeCols, afterCols);

  const counts = {
    added: added.length,
    modified: modified.length,
    removed: removed.length,
  };
  const total = counts.added + counts.modified + counts.removed;
  const severity: Severity =
    counts.modified > 0
      ? 'high'
      : counts.removed > 0 || schemaChanges.removedColumns.length > 0
        ? 'medium'
        : 'low';

  return {
    ...counts,
    total,
    severity,
    headline: describeCounts(counts.added, counts.modified, counts.removed, schemaChanges),
    schemaChanges,
    items: [...modified, ...added, ...removed],
  };
}

export function countTypes(items: DiffItem[]): Record<ChangeType, number> {
  const counts: Record<ChangeType, number> = { added: 0, modified: 0, removed: 0 };
  for (const item of items) counts[item.type] += 1;
  return counts;
}

export function exportCompareAsCsv(compare: CompareResult, typeFilter: ChangeType | 'all' = 'all'): string {
  const rows: string[] = [
    ['change_type', 'record_id', 'record_title', 'field', 'before_value', 'after_value'].join(','),
  ];

  if (typeFilter === 'all') {
    for (const col of compare.schemaChanges.addedColumns) {
      rows.push(['schema_column_added', '', '', col, '', 'present'].map(csvEscapeCell).join(','));
    }
    for (const col of compare.schemaChanges.removedColumns) {
      rows.push(['schema_column_removed', '', '', col, 'present', ''].map(csvEscapeCell).join(','));
    }
  }

  const items = typeFilter === 'all' ? compare.items : compare.items.filter((item) => item.type === typeFilter);
  for (const item of items) {
    if (item.fields.length === 0) {
      rows.push([item.type, item.id, item.title, '', '', ''].map(csvEscapeCell).join(','));
      continue;
    }
    for (const field of item.fields) {
      rows.push(
        [item.type, item.id, item.title, field.field, field.before ?? '', field.after ?? '']
          .map(csvEscapeCell)
          .join(','),
      );
    }
  }

  return `${rows.join('\r\n')}\r\n`;
}
