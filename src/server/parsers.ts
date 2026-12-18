import type { NormalizedRecord, SourceFormat } from '../shared';
import { canonical, extractColumns, sha256 } from './diff';

export interface ParserConfig {
  parser: string;
  format?: SourceFormat;
  itemsPath?: string | null;
  idField?: string | null;
  titleField?: string | null;
  ignoredFields?: string[];
  maxRecords?: number;
}

export class SourceFormatError extends Error {}

const DEFAULT_MAX_GENERIC_RECORDS = 500;
const HARD_MAX_GENERIC_RECORDS = 5000;
const MAX_FIELD_CHARS = 1600;

function clean(value: unknown, max = MAX_FIELD_CHARS): string {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'string' ? value : String(value);
  return text.replace(/\s+/g, ' ').trim().slice(0, max);
}

function truncate(text: string, max = 150): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).trimEnd()}…`;
}

function compact(fields: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === null || value === undefined) continue;
    const text = clean(value);
    if (text !== '') out[key] = text;
  }
  return out;
}

function iso(value: unknown): string | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString();
}

function getPath(obj: unknown, path: string): unknown {
  let current: unknown = obj;
  for (const segment of path.split('.')) {
    if (current === null || current === undefined || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

// ---------- Format detection & delimited parsing ----------

export type DetectedFormat = 'json' | 'csv' | 'tsv';

export function detectSourceFormat(options: {
  format?: SourceFormat;
  contentType?: string | null;
  url?: string;
  rawText: string;
}): DetectedFormat {
  if (options.format === 'json' || options.format === 'csv' || options.format === 'tsv') {
    return options.format;
  }

  const ct = (options.contentType ?? '').toLowerCase();
  if (ct.includes('text/tab-separated-values') || ct.includes('text/tsv')) return 'tsv';
  if (ct.includes('text/csv') || ct.includes('application/csv')) return 'csv';
  if (ct.includes('application/json') || ct.includes('+json')) return 'json';

  if (options.url) {
    try {
      const pathname = new URL(options.url).pathname.toLowerCase();
      if (pathname.endsWith('.tsv')) return 'tsv';
      if (pathname.endsWith('.csv')) return 'csv';
      if (pathname.endsWith('.json') || pathname.endsWith('.geojson')) return 'json';
    } catch {
      // Fall through to content sniffing
    }
  }

  const trimmed = options.rawText.replace(/^\uFEFF/, '').trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return 'json';
  const firstLine = trimmed.split(/\r?\n/, 1)[0] ?? '';
  if (firstLine.includes('\t') && !firstLine.includes(',')) return 'tsv';
  if (firstLine.includes(',')) return 'csv';
  return 'json';
}

/** Parse RFC 4180 CSV or TSV text into object records and normalized header names. */
export function parseDelimited(
  input: string,
  delimiter: ',' | '\t' = ',',
): { headers: string[]; rows: Record<string, string>[] } {
  const text = input.replace(/^\uFEFF/, '');
  const matrix: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(cell);
      matrix.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      matrix.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    matrix.push(row);
  }

  const nonEmptyRows = matrix.filter((cells) => cells.some((value) => value.trim() !== ''));
  if (nonEmptyRows.length < 2) {
    throw new SourceFormatError(
      `The ${delimiter === '\t' ? 'TSV' : 'CSV'} feed needs a header row and at least one data row.`,
    );
  }

  const rawHeaders = nonEmptyRows[0];
  const seenHeaders = new Map<string, number>();
  const headers = rawHeaders.map((header, idx) => {
    const base = clean(header, 100) || `column_${idx + 1}`;
    const count = seenHeaders.get(base) ?? 0;
    seenHeaders.set(base, count + 1);
    return count === 0 ? base : `${base}_${count + 1}`;
  });

  const rows: Record<string, string>[] = [];
  for (let r = 1; r < nonEmptyRows.length; r++) {
    const cells = nonEmptyRows[r];
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = cells[c] ?? '';
    }
    rows.push(obj);
  }

  return { headers, rows };
}

export function parseRawPayload(
  rawText: string,
  format: DetectedFormat,
): { raw: unknown; rawFormat: DetectedFormat; headers?: string[] } {
  if (format === 'csv' || format === 'tsv') {
    const parsed = parseDelimited(rawText, format === 'tsv' ? '\t' : ',');
    return { raw: parsed.rows, rawFormat: format, headers: parsed.headers };
  }
  try {
    return { raw: JSON.parse(rawText), rawFormat: 'json' };
  } catch {
    throw new SourceFormatError('The source did not return valid JSON.');
  }
}

// ---------- Built-in parsers ----------

function normalizeUsgs(raw: any): NormalizedRecord[] {
  if (!Array.isArray(raw?.features)) throw new SourceFormatError('USGS response did not include a features list.');
  return raw.features.map((feature: any): NormalizedRecord => {
    const p = feature.properties ?? {};
    const coords = feature.geometry?.coordinates ?? [];
    const title = clean(p.title, 180) || `M ${p.mag} - ${p.place}`;
    return {
      id: String(feature.id ?? `${p.net}${p.code}`),
      title,
      fields: compact({
        magnitude: p.mag,
        place: p.place,
        time: iso(p.time),
        updated: iso(p.updated),
        review_status: p.status,
        tsunami: p.tsunami === 1 ? 'Yes' : p.tsunami === 0 ? 'No' : undefined,
        alert: p.alert ?? 'none',
        significance: p.sig,
        depth_km: typeof coords[2] === 'number' ? coords[2] : undefined,
        latitude: coords[1],
        longitude: coords[0],
        event_url: p.url,
      }),
    };
  });
}

function normalizeFedReg(raw: any): NormalizedRecord[] {
  if (!Array.isArray(raw?.results)) throw new SourceFormatError('Federal Register response did not include results.');
  return raw.results.map((doc: any): NormalizedRecord => {
    const agencies = Array.isArray(doc.agencies)
      ? doc.agencies.map((a: any) => clean(a?.name ?? a?.raw_name)).filter(Boolean).join('; ')
      : '';
    const title = clean(doc.title, 220) || clean(doc.document_number, 60);
    return {
      id: String(doc.document_number ?? sha256(canonical(doc)).slice(0, 16)),
      title,
      fields: compact({
        title,
        document_type: doc.type,
        publication_date: doc.publication_date,
        agencies,
        abstract: doc.abstract,
        docket_ids: Array.isArray(doc.docket_ids) ? doc.docket_ids.join(', ') : doc.docket_ids,
        regulation_id_numbers: Array.isArray(doc.regulation_id_numbers)
          ? doc.regulation_id_numbers.join(', ')
          : doc.regulation_id_numbers,
        effective_on: doc.effective_on,
        comments_close_on: doc.comments_close_on,
        html_url: doc.html_url,
        pdf_url: doc.pdf_url,
      }),
    };
  });
}

function normalizeFda(raw: any): NormalizedRecord[] {
  if (!Array.isArray(raw?.results)) throw new SourceFormatError('openFDA response did not include results.');
  return raw.results.map((item: any): NormalizedRecord => {
    const description = clean(item.product_description);
    return {
      id: String(item.recall_number ?? `${item.event_id}-${sha256(canonical(item)).slice(0, 8)}`),
      title: truncate(description || clean(item.recalling_firm) || 'Food enforcement record', 160),
      fields: compact({
        product_description: description,
        recalling_firm: item.recalling_firm,
        classification: item.classification,
        status: item.status,
        reason_for_recall: item.reason_for_recall,
        distribution_pattern: item.distribution_pattern,
        product_quantity: item.product_quantity,
        voluntary_mandated: item.voluntary_mandated,
        initial_firm_notification: item.initial_firm_notification,
        report_date: item.report_date,
        recall_initiation_date: item.recall_initiation_date,
        center_classification_date: item.center_classification_date,
        termination_date: item.termination_date,
        city: item.city,
        state: item.state,
        country: item.country,
        event_id: item.event_id,
      }),
    };
  });
}

function normalizePetitions(raw: any): NormalizedRecord[] {
  if (!Array.isArray(raw?.data)) throw new SourceFormatError('Petitions response did not include a data list.');
  return raw.data.map((petition: any): NormalizedRecord => {
    const a = petition.attributes ?? {};
    const response = a.government_response;
    return {
      id: String(petition.id),
      title: clean(a.action, 220),
      fields: compact({
        state: a.state,
        signature_count: a.signature_count,
        created_at: a.created_at,
        opened_at: a.opened_at,
        closing_date: a.closing_date,
        scheduled_debate_date: a.scheduled_debate_date,
        government_response: response?.summary,
        government_responded_on: response?.responded_on,
        debate_scheduled_on: a.debate_scheduled_on,
        debate_outcome_at: a.debate_outcome_at,
        creator_name: a.creator_name,
        petition_url: `https://petition.parliament.uk/petitions/${petition.id}`,
      }),
    };
  });
}

function normalizeNyc311(raw: any): NormalizedRecord[] {
  if (!Array.isArray(raw)) throw new SourceFormatError('NYC Open Data response was not a list.');
  return raw.map((item: any): NormalizedRecord => {
    const kind = clean(item.complaint_type, 80) || 'Service request';
    const detail = clean(item.descriptor, 80);
    const place = clean(item.incident_address, 100) || clean(item.borough, 60) || 'New York City';
    return {
      id: String(item.unique_key),
      title: truncate(`${kind}${detail && detail !== 'N/A' ? ` — ${detail}` : ''} · ${place}`, 170),
      fields: compact({
        complaint_type: kind,
        descriptor: detail && detail !== 'N/A' ? detail : undefined,
        status: item.status,
        agency: item.agency_name ?? item.agency,
        created: item.created_date,
        address: place,
        borough: item.borough,
        zip: item.incident_zip,
        resolution: item.resolution_description,
        resolution_updated: item.resolution_action_updated_date,
        channel: item.open_data_channel_type,
      }),
    };
  });
}

// ---------- Generic JSON / CSV / TSV / CKAN parser ----------

function selectArray(raw: any, itemsPath?: string | null): any[] {
  if (itemsPath) {
    const found = getPath(raw, itemsPath);
    if (!Array.isArray(found)) {
      throw new SourceFormatError(`No list found at "${itemsPath}". Check the items path.`);
    }
    return found;
  }
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw?.result?.records)) return raw.result.records;

  const preferred = ['results', 'data', 'items', 'records', 'features', 'documents', 'rows', 'entries', 'value'];
  if (raw && typeof raw === 'object') {
    for (const key of preferred) {
      const candidate = raw[key];
      if (Array.isArray(candidate)) return candidate;
    }
    const found = findFirstArray(raw);
    if (Array.isArray(found)) return found;
  }
  throw new SourceFormatError('No list of records found. Enter an items path, for example "data.items".');
}

function findFirstArray(node: any, depth = 0): any[] | null {
  if (depth > 3 || !node || typeof node !== 'object') return null;
  const entries = Array.isArray(node) ? [node] : Object.values(node);
  for (const value of entries) {
    if (Array.isArray(value) && value.some((item) => item && typeof item === 'object' && !Array.isArray(item))) {
      return value;
    }
  }
  for (const value of entries) {
    if (value && typeof value === 'object') {
      const found = findFirstArray(value, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function flattenValue(value: unknown, prefix: string, out: Record<string, string>, depth: number): void {
  if (Object.keys(out).length >= 50 || value === null || value === undefined) return;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    const text = clean(value);
    if (text !== '') out[prefix] = text;
    return;
  }
  if (depth >= 2) return;
  if (Array.isArray(value)) {
    if (value.every((item) => item === null || ['string', 'number', 'boolean'].includes(typeof item))) {
      const text = clean(value.filter((item) => item !== null && item !== undefined).join(', '));
      if (text !== '') out[prefix] = text;
      return;
    }
    const labels = value
      .map((item) => (item && typeof item === 'object' ? (item as any).name ?? (item as any).title ?? (item as any).label : item))
      .filter((item) => typeof item === 'string' || typeof item === 'number');
    if (labels.length > 0 && labels.length === value.length) {
      const text = clean(labels.join('; '));
      if (text !== '') out[prefix] = text;
    }
    return;
  }
  if (typeof value === 'object') {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      flattenValue(nested, `${prefix}.${key}`, out, depth + 1);
    }
  }
}

function resolveMaxRecords(value?: number): number {
  if (!Number.isFinite(value) || !value || value <= 0) return DEFAULT_MAX_GENERIC_RECORDS;
  return Math.min(HARD_MAX_GENERIC_RECORDS, Math.max(1, Math.round(value)));
}

function normalizeGeneric(raw: any, config: ParserConfig): NormalizedRecord[] {
  const list = selectArray(raw, config.itemsPath).filter(
    (item) => item !== null && item !== undefined && (typeof item !== 'object' || !Array.isArray(item)),
  );
  if (list.length === 0) throw new SourceFormatError('The feed returned an empty list of records.');
  const limit = resolveMaxRecords(config.maxRecords);
  const limited = list.slice(0, limit);

  const rawRecords: { item?: Record<string, unknown>; id?: string; title?: string; fields: Record<string, string> }[] =
    limited.map((item: any, index: number) => {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) {
        const title = clean(item, 220) || `Record ${index + 1}`;
        return { id: `item-${sha256(canonical(item)).slice(0, 12)}`, title, fields: { value: title } };
      }
      const flat: Record<string, string> = {};
      flattenValue(item, '', flat, 0);
      const fields: Record<string, string> = {};
      for (const [key, value] of Object.entries(flat)) {
        const finalKey = key.replace(/^\./, '') || 'value';
        fields[finalKey] = value;
      }
      return { item: item as Record<string, unknown>, fields };
    });

  const idCandidates = [
    'id',
    '_id',
    'uuid',
    'unique_key',
    'key',
    'document_number',
    'recall_number',
    'number',
    'code',
    'slug',
    'name',
  ];
  const titleCandidates = [
    'title',
    'name',
    'action',
    'headline',
    'label',
    'subject',
    'product_description',
    'description',
    'summary',
    'place',
  ];

  const ignoredSet = new Set((config.ignoredFields ?? []).map((f) => f.trim().toLowerCase()).filter(Boolean));

  const baseIds: string[] = rawRecords.map(({ item, id, fields }) => {
    let candidate: unknown;
    if (config.idField) candidate = getPath(item, config.idField);
    else if (id) candidate = id;
    else {
      for (const key of idCandidates) {
        const value = item?.[key] ?? fields[key];
        if (value !== undefined && value !== null && String(value).trim() !== '') {
          candidate = value;
          break;
        }
      }
    }
    if (candidate === undefined || candidate === null || String(candidate).trim() === '') {
      // Hash fields after removing ignored columns so volatile ignored fields don't break row identity.
      const identitySource: Record<string, string> = {};
      for (const [k, v] of Object.entries(fields)) {
        if (!ignoredSet.has(k.toLowerCase())) identitySource[k] = v;
      }
      return `sha-${sha256(canonical(Object.keys(identitySource).length ? identitySource : item)).slice(0, 16)}`;
    }
    return clean(candidate, 160);
  });

  const seen = new Map<string, number>();
  return rawRecords.map(({ item, title, fields }, index: number) => {
    let id = baseIds[index];
    const count = seen.get(id) ?? 0;
    seen.set(id, count + 1);
    if (count > 0) id = `${id}-${sha256(canonical(item ?? fields)).slice(0, 8)}-${count}`;

    let resolvedTitle = title ?? '';
    if (!resolvedTitle && config.titleField) resolvedTitle = clean(getPath(item, config.titleField), 220);
    if (!resolvedTitle) {
      for (const key of titleCandidates) {
        const value = fields[key] ?? item?.[key];
        if (typeof value === 'string' && value.trim() !== '') {
          resolvedTitle = clean(value, 220);
          break;
        }
      }
    }
    if (!resolvedTitle) resolvedTitle = `Record ${id}`;
    return { id, title: resolvedTitle, fields };
  });
}

function applyIgnoredFields(
  records: NormalizedRecord[],
  ignoredFields: string[] | undefined,
  explicitHeaders?: string[],
): { records: NormalizedRecord[]; columns: string[] } {
  const ignoredSet = new Set((ignoredFields ?? []).map((f) => f.trim().toLowerCase()).filter(Boolean));
  const cleanedRecords =
    ignoredSet.size === 0
      ? records
      : records.map((record) => {
          const nextFields: Record<string, string> = {};
          for (const [key, value] of Object.entries(record.fields)) {
            if (!ignoredSet.has(key.toLowerCase())) nextFields[key] = value;
          }
          return { ...record, fields: nextFields };
        });

  const filteredExplicit = explicitHeaders?.filter((h) => !ignoredSet.has(h.toLowerCase()));
  const columns = extractColumns(cleanedRecords, filteredExplicit);
  return { records: cleanedRecords, columns };
}

// ---------- Entry points ----------

export function normalizeDataset(
  parser: string,
  raw: unknown,
  config: ParserConfig,
  explicitHeaders?: string[],
): { records: NormalizedRecord[]; columns: string[] } {
  let records: NormalizedRecord[];
  switch (parser) {
    case 'usgs':
      records = normalizeUsgs(raw);
      break;
    case 'fedreg':
      records = normalizeFedReg(raw);
      break;
    case 'fda':
      records = normalizeFda(raw);
      break;
    case 'petitions':
      records = normalizePetitions(raw);
      break;
    case 'nyc311':
      records = normalizeNyc311(raw);
      break;
    case 'generic':
    case 'csv':
    case 'tsv':
    case 'socrata':
    case 'ckan':
    default:
      records = normalizeGeneric(raw, config);
      break;
  }
  if (!Array.isArray(records) || records.length === 0) {
    throw new SourceFormatError('The feed contained no usable records.');
  }
  return applyIgnoredFields(records, config.ignoredFields, explicitHeaders);
}

export function normalizePayload(parser: string, raw: unknown, config: ParserConfig): NormalizedRecord[] {
  return normalizeDataset(parser, raw, config).records;
}

export { truncate };
