import type {
  ChangeEvent,
  CheckAllResult,
  CheckResult,
  CompareResult,
  DailyActivity,
  NormalizedRecord,
  OverviewData,
  PaginationMode,
  ProvenanceManifest,
  SnapshotDetail,
  SnapshotMeta,
  Source,
  SourceFormat,
  SourceSummary,
} from '../shared';
import { dispatchAlertsForChange } from './alerts';
import {
  BUILTINS,
  CATEGORIES,
  CATEGORY_COLORS,
  CUSTOM_GLYPHS,
  USER_AGENT,
  buildBackfillRequests,
  builtinToSource,
  resolveLiveUrl,
  type BackfillRequest,
} from './catalog';
import {
  dayKeys,
  db,
  deleteSourceRecord,
  getChange,
  getLatestSnapshotRow,
  getSnapshotRow,
  getSource,
  getSourceDetail,
  insertChange,
  insertSnapshot,
  insertSource,
  listChanges,
  listDueSources,
  listSnapshotsForSource,
  listSourceSummaries,
  listSources,
  snapshotCount,
  summarizeSource,
  updateSource,
} from './db';
import {
  computeSchemaHash,
  describeCounts,
  diffRecords,
  hasSchemaChanges,
  recordsHash,
  sha256,
} from './diff';
import {
  SourceFormatError,
  detectSourceFormat,
  normalizeDataset,
  parseRawPayload,
  type DetectedFormat,
  type ParserConfig,
} from './parsers';
import { validatePublicHttpUrl } from './security';
import { readSnapshotRawText } from './storage';
import { runPerKey, runPool } from './pool';

export class InputError extends Error {}
export class NotFoundError extends Error {}

const MAX_LIVE_BYTES = 12 * 1024 * 1024;
const MAX_CUSTOM_BYTES = 8 * 1024 * 1024;
const MAX_PAGINATION_PAGES = 10;
const RETRY_DELAY_MS = 5 * 60 * 1000;
const ROBOTS_TTL_MS = 30 * 60 * 1000;
/** Global cap for concurrent source checks; at most one check per host at a time. */
const SWEEP_CONCURRENCY = 16;
const FETCH_ATTEMPTS = 3;
const locks = new Set<string>();
const robotsCache = new Map<string, { expiresAt: number; rules: { disallow: string[]; allow: string[] } }>();
let sweeping = false;

function nowIso(): string {
  return new Date().toISOString();
}

function addMinutes(iso: string, minutes: number): string {
  return new Date(new Date(iso).getTime() + minutes * 60_000).toISOString();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Next check time with ±10 % jitter so thousands of sources sharing an
 * interval do not become due in the same sweep (thundering herd).
 */
function jitteredNextCheck(iso: string, intervalMinutes: number): string {
  const jitter = intervalMinutes * (Math.random() * 0.2 - 0.1);
  return addMinutes(iso, Math.max(1, intervalMinutes + jitter));
}

/** Grouping key for sweep politeness: one concurrent check per host. */
function hostKeyFor(source: Source): string {
  try {
    return new URL(source.url).host.toLowerCase();
  } catch {
    return source.id;
  }
}

function parserConfig(source: Source): ParserConfig {
  return {
    parser: source.parser,
    format: source.format,
    itemsPath: source.itemsPath,
    idField: source.idField,
    titleField: source.titleField,
    ignoredFields: source.ignoredFields,
    maxRecords: source.maxRecords,
  };
}

// ---------- robots.txt support ----------

function parseRobotsTxt(body: string): { disallow: string[]; allow: string[] } {
  const groups: { agents: string[]; disallow: string[]; allow: string[] }[] = [];
  let current: { agents: string[]; disallow: string[]; allow: string[] } | null = null;

  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.split('#', 1)[0].trim();
    if (!line) continue;
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (key === 'user-agent') {
      if (!current || current.disallow.length > 0 || current.allow.length > 0) {
        current = { agents: [], disallow: [], allow: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
    } else if (current && key === 'disallow' && value) {
      current.disallow.push(value);
    } else if (current && key === 'allow' && value) {
      current.allow.push(value);
    }
  }

  const own = groups.find((g) => g.agents.some((a) => a.includes('civicdataobservatory')));
  const wildcard = groups.find((g) => g.agents.includes('*'));
  const target = own ?? wildcard;
  return target ? { disallow: target.disallow, allow: target.allow } : { disallow: [], allow: [] };
}

export function isPathAllowedByRobots(pathname: string, rules: { disallow: string[]; allow: string[] }): boolean {
  let bestAllow = -1;
  let bestDisallow = -1;
  for (const prefix of rules.allow) {
    if (pathname.startsWith(prefix)) bestAllow = Math.max(bestAllow, prefix.length);
  }
  for (const prefix of rules.disallow) {
    if (pathname.startsWith(prefix)) bestDisallow = Math.max(bestDisallow, prefix.length);
  }
  if (bestDisallow < 0) return true;
  return bestAllow >= bestDisallow;
}

async function checkRobotsAllowed(targetUrl: string): Promise<void> {
  const url = new URL(targetUrl);
  const now = Date.now();
  let cached = robotsCache.get(url.origin);
  if (!cached || cached.expiresAt <= now) {
    try {
      const robotsUrl = `${url.origin}/robots.txt`;
      const response = await fetch(robotsUrl, {
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(4000),
      });
      const rules = response.ok ? parseRobotsTxt(await response.text()) : { disallow: [], allow: [] };
      cached = { expiresAt: now + ROBOTS_TTL_MS, rules };
    } catch {
      cached = { expiresAt: now + ROBOTS_TTL_MS, rules: { disallow: [], allow: [] } };
    }
    robotsCache.set(url.origin, cached);
  }
  if (!isPathAllowedByRobots(url.pathname + url.search, cached.rules)) {
    throw new InputError(`Fetching ${url.pathname} is disallowed by ${url.origin}/robots.txt.`);
  }
}

// ---------- Fetching & Pagination ----------

export interface FetchPayloadResult {
  notModified: boolean;
  rawText: string;
  httpStatus: number;
  etag: string | null;
  lastModified: string | null;
  contentType: string | null;
}

/** Failure worth retrying (network blip, 429, 5xx); everything else fails fast. */
class TransientFetchError extends Error {}

async function fetchSingleOnce(
  url: string,
  maxBytes: number,
  conditional?: { etag?: string | null; lastModified?: string | null },
): Promise<FetchPayloadResult> {
  const headers: Record<string, string> = {
    Accept: 'application/json, text/csv;q=0.9, text/tab-separated-values;q=0.8, text/plain;q=0.7, */*;q=0.5',
    'User-Agent': USER_AGENT,
  };
  if (conditional?.etag) headers['If-None-Match'] = conditional.etag;
  if (conditional?.lastModified) headers['If-Modified-Since'] = conditional.lastModified;

  let response: Response;
  try {
    response = await fetch(url, {
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error: any) {
    const timeout = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    if (timeout) {
      // A 30s timeout already consumed the budget; retrying would triple it.
      throw new Error('The source took longer than 30 seconds to answer.');
    }
    throw new TransientFetchError(`Could not reach the source (${error?.message ?? 'network error'}).`);
  }

  if (response.status === 304) {
    return {
      notModified: true,
      rawText: '',
      httpStatus: 304,
      etag: response.headers.get('etag') ?? conditional?.etag ?? null,
      lastModified: response.headers.get('last-modified') ?? conditional?.lastModified ?? null,
      contentType: response.headers.get('content-type'),
    };
  }

  if (response.status === 429 || response.status >= 500) {
    throw new TransientFetchError(`The source returned HTTP ${response.status}.`);
  }

  if (!response.ok) {
    throw new Error(`The source returned HTTP ${response.status}.`);
  }

  const declared = Number(response.headers.get('content-length') ?? 0);
  if (declared > maxBytes) throw new Error('The source response is larger than the size limit.');
  const text = await response.text();
  if (text.length > maxBytes) throw new Error('The source response is larger than the size limit.');
  if (!text.trim()) throw new Error('The source returned an empty response.');

  return {
    notModified: false,
    rawText: text,
    httpStatus: response.status,
    etag: response.headers.get('etag'),
    lastModified: response.headers.get('last-modified'),
    contentType: response.headers.get('content-type'),
  };
}

/** fetchSingleOnce with exponential backoff for transient failures only. */
async function fetchSingle(
  url: string,
  maxBytes: number,
  conditional?: { etag?: string | null; lastModified?: string | null },
): Promise<FetchPayloadResult> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetchSingleOnce(url, maxBytes, conditional);
    } catch (error) {
      if (!(error instanceof TransientFetchError) || attempt >= FETCH_ATTEMPTS) throw error;
      await sleep(300 * 2 ** (attempt - 1) + Math.random() * 200);
    }
  }
}

function buildPaginatedUrl(baseUrl: string, mode: PaginationMode, pageSize: number, offset: number): string {
  const url = new URL(baseUrl);
  if (mode === 'socrata') {
    url.searchParams.set('$limit', String(pageSize));
    url.searchParams.set('$offset', String(offset));
  } else if (mode === 'ckan' || mode === 'offset') {
    url.searchParams.set('limit', String(pageSize));
    url.searchParams.set('offset', String(offset));
  }
  return url.toString();
}

function extractRowsForPagination(raw: unknown, mode: PaginationMode): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (mode === 'ckan' && Array.isArray((raw as any)?.result?.records)) {
    return (raw as any).result.records;
  }
  for (const key of ['results', 'data', 'items', 'records', 'rows']) {
    if (Array.isArray((raw as any)?.[key])) return (raw as any)[key];
  }
  return [];
}

async function fetchSourcePayload(
  url: string,
  source: Pick<Source, 'paginationMode' | 'maxRecords' | 'format' | 'builtin'>,
  maxBytes: number,
  conditional?: { etag?: string | null; lastModified?: string | null },
): Promise<FetchPayloadResult> {
  if (!source.builtin) {
    await validatePublicHttpUrl(url);
    await checkRobotsAllowed(url);
  }

  if (source.paginationMode === 'none') {
    return fetchSingle(url, maxBytes, conditional);
  }

  const targetTotal = Math.min(5000, Math.max(50, source.maxRecords || 500));
  const pageSize = Math.min(250, targetTotal);
  const firstPageUrl = buildPaginatedUrl(url, source.paginationMode, pageSize, 0);
  const first = await fetchSingle(firstPageUrl, maxBytes, conditional);
  if (first.notModified) return first;

  const detected = detectSourceFormat({ format: source.format, contentType: first.contentType, url, rawText: first.rawText });
  if (detected !== 'json') {
    return first;
  }

  let parsedFirst: unknown;
  try {
    parsedFirst = JSON.parse(first.rawText);
  } catch {
    return first;
  }

  const combined = [...extractRowsForPagination(parsedFirst, source.paginationMode)];
  let page = 1;
  let totalBytes = first.rawText.length;

  while (combined.length < targetTotal && page < MAX_PAGINATION_PAGES) {
    const expectedCount = page * pageSize;
    if (combined.length < expectedCount) break;
    const nextUrl = buildPaginatedUrl(url, source.paginationMode, pageSize, combined.length);
    const next = await fetchSingle(nextUrl, maxBytes - totalBytes);
    totalBytes += next.rawText.length;
    if (totalBytes > maxBytes) break;

    let parsedNext: unknown;
    try {
      parsedNext = JSON.parse(next.rawText);
    } catch {
      break;
    }
    const nextRows = extractRowsForPagination(parsedNext, source.paginationMode);
    if (nextRows.length === 0) break;
    combined.push(...nextRows);
    page += 1;
  }

  return {
    ...first,
    rawText: JSON.stringify(combined.slice(0, targetTotal)),
  };
}

// ---------- Ingestion ----------

interface IngestOptions {
  rawText: string;
  capturedAt: string;
  detectedAt: string;
  kind: 'capture' | 'backfill';
  note: string | null;
  httpStatus?: number | null;
  etag?: string | null;
  lastModified?: string | null;
  contentType?: string | null;
  url?: string;
}

interface IngestResult {
  status: 'baseline' | 'changed' | 'same';
  snapshotId: number;
  version: number;
  changeId?: number;
  added: number;
  modified: number;
  removed: number;
  fromSnapshotId?: number;
  fromVersion?: number;
  recordCount: number;
}

export function ingestPayload(source: Source, options: IngestOptions): IngestResult {
  const detectedFormat: DetectedFormat = detectSourceFormat({
    format: source.format,
    contentType: options.contentType,
    url: options.url ?? source.url,
    rawText: options.rawText,
  });

  const { raw, rawFormat, headers } = parseRawPayload(options.rawText, detectedFormat);
  const { records, columns } = normalizeDataset(source.parser, raw, parserConfig(source), headers);
  const hash = recordsHash(records);
  const schHash = computeSchemaHash(columns);
  const rawHash = sha256(options.rawText);
  const latest = getLatestSnapshotRow(source.id);

  if (latest && latest.content_hash === hash && (!latest.schema_hash || latest.schema_hash === schHash)) {
    return {
      status: 'same',
      snapshotId: latest.id,
      version: latest.version,
      added: 0,
      modified: 0,
      removed: 0,
      fromSnapshotId: latest.id,
      fromVersion: latest.version,
      recordCount: latest.record_count,
    };
  }

  const inserted = insertSnapshot({
    sourceId: source.id,
    capturedAt: options.capturedAt,
    contentHash: hash,
    rawHash,
    schemaHash: schHash,
    columns,
    httpStatus: options.httpStatus ?? null,
    etag: options.etag ?? null,
    lastModified: options.lastModified ?? null,
    contentType: options.contentType ?? null,
    rawFormat,
    recordCount: records.length,
    kind: options.kind,
    note: options.note,
    records,
    rawText: options.rawText,
  });

  if (!latest) {
    return {
      status: 'baseline',
      snapshotId: inserted.id,
      version: inserted.version,
      added: 0,
      modified: 0,
      removed: 0,
      recordCount: records.length,
    };
  }

  let before: NormalizedRecord[] = [];
  let beforeColumns: string[] = [];
  try {
    before = JSON.parse(latest.records_json);
    beforeColumns = JSON.parse(latest.columns_json || '[]');
  } catch {
    before = [];
    beforeColumns = [];
  }

  const diff = diffRecords(before, records, { beforeColumns, afterColumns: columns });
  let changeId: number | undefined;
  if (diff.total > 0 || hasSchemaChanges(diff.schemaChanges)) {
    changeId = insertChange({
      sourceId: source.id,
      fromSnapshotId: latest.id,
      toSnapshotId: inserted.id,
      detectedAt: options.detectedAt,
      added: diff.added,
      removed: diff.removed,
      modified: diff.modified,
      total: diff.total,
      severity: diff.severity,
      headline: diff.headline,
      schemaChanges: diff.schemaChanges,
      items: diff.items,
    });
  }

  return {
    status: 'changed',
    snapshotId: inserted.id,
    version: inserted.version,
    changeId,
    added: diff.added,
    modified: diff.modified,
    removed: diff.removed,
    fromSnapshotId: latest.id,
    fromVersion: latest.version,
    recordCount: records.length,
  };
}

/** Fetch one source now. Keeps the previous snapshot if the fetch or parse fails. */
export async function checkSource(source: Source): Promise<CheckResult> {
  if (locks.has(source.id)) {
    return { sourceId: source.id, sourceName: source.name, result: 'skipped', message: 'A check is already running.' };
  }
  locks.add(source.id);
  try {
    const liveUrl = resolveLiveUrl(source);
    const latest = getLatestSnapshotRow(source.id);
    const conditional =
      source.paginationMode === 'none' && liveUrl === source.url && latest
        ? { etag: latest.etag, lastModified: latest.last_modified }
        : undefined;

    const fetched = await fetchSourcePayload(
      liveUrl,
      source,
      source.builtin ? MAX_LIVE_BYTES : MAX_CUSTOM_BYTES,
      conditional,
    );
    const detectedAt = nowIso();
    const nextCheckAt = jitteredNextCheck(detectedAt, source.intervalMinutes);

    if (fetched.notModified && latest) {
      updateSource(source.id, {
        url: liveUrl,
        status: 'live',
        lastCheckedAt: detectedAt,
        nextCheckAt,
        lastError: null,
        lastResult: 'unchanged',
      });
      return {
        sourceId: source.id,
        sourceName: source.name,
        result: 'unchanged',
        message: `Source returned HTTP 304 Not Modified. ${latest.record_count} records match version ${latest.version}.`,
        toSnapshotId: latest.id,
        fromSnapshotId: latest.id,
      };
    }

    const result = ingestPayload(source, {
      rawText: fetched.rawText,
      capturedAt: detectedAt,
      detectedAt,
      kind: 'capture',
      note: null,
      httpStatus: fetched.httpStatus,
      etag: fetched.etag,
      lastModified: fetched.lastModified,
      contentType: fetched.contentType,
      url: liveUrl,
    });

    if (result.status === 'changed') {
      updateSource(source.id, {
        url: liveUrl,
        status: 'live',
        lastCheckedAt: detectedAt,
        lastChangedAt: detectedAt,
        nextCheckAt,
        lastError: null,
        lastResult: 'changed',
      });

      if (result.changeId) {
        const changeEvent = getChange(result.changeId);
        if (changeEvent) {
          void dispatchAlertsForChange(source, changeEvent);
        }
      }

      return {
        sourceId: source.id,
        sourceName: source.name,
        result: 'changed',
        message: `Change detected: ${describeCounts(result.added, result.modified, result.removed)}.`,
        added: result.added,
        modified: result.modified,
        removed: result.removed,
        changeId: result.changeId,
        toSnapshotId: result.snapshotId,
        fromSnapshotId: result.fromSnapshotId,
      };
    }

    updateSource(source.id, {
      url: liveUrl,
      status: 'live',
      lastCheckedAt: detectedAt,
      nextCheckAt,
      lastError: null,
      lastResult: result.status === 'baseline' ? 'new' : 'unchanged',
    });
    return {
      sourceId: source.id,
      sourceName: source.name,
      result: 'unchanged',
      message:
        result.status === 'baseline'
          ? `Baseline saved with ${result.recordCount} records.`
          : `No changes. ${result.recordCount} records match version ${result.version}.`,
      toSnapshotId: result.snapshotId,
      fromSnapshotId: result.fromSnapshotId ?? result.snapshotId,
    };
  } catch (error: any) {
    const failedAt = nowIso();
    const message = (error?.message ?? 'Unknown error').slice(0, 400);
    updateSource(source.id, {
      status: 'error',
      lastCheckedAt: failedAt,
      nextCheckAt: addMinutes(failedAt, Math.max(5, Math.ceil(RETRY_DELAY_MS / 60000))),
      lastError: message,
      lastResult: 'error',
    });
    return { sourceId: source.id, sourceName: source.name, result: 'error', message };
  } finally {
    locks.delete(source.id);
  }
}

async function runBackfillRequest(source: Source, request: BackfillRequest, index: number, total: number): Promise<void> {
  try {
    const fetched = await fetchSingle(request.url, MAX_LIVE_BYTES);
    const result = ingestPayload(source, {
      rawText: fetched.rawText,
      capturedAt: request.capturedAt,
      detectedAt: request.detectedAt,
      kind: 'backfill',
      note: request.note,
      httpStatus: fetched.httpStatus,
      etag: fetched.etag,
      lastModified: fetched.lastModified,
      contentType: fetched.contentType,
      url: request.url,
    });
    if (result.status === 'changed') {
      const current = getSource(source.id);
      if (current && (!current.lastChangedAt || request.detectedAt > current.lastChangedAt)) {
        updateSource(source.id, { lastChangedAt: request.detectedAt });
      }
    }
    console.log(`[backfill] ${source.id} ${index + 1}/${total}: ${result.status} (v${result.version})`);
  } catch (error: any) {
    console.warn(`[backfill] ${source.id} ${index + 1}/${total} failed: ${error?.message ?? error}`);
  }
}

async function ensureBuiltins(): Promise<void> {
  const existing = new Map(listSources().map((s) => [s.id, s]));
  const now = nowIso();
  for (const def of BUILTINS) {
    const found = existing.get(def.id);
    if (!found) {
      insertSource(builtinToSource(def, now));
      console.log(`[bootstrap] Added built-in source: ${def.name}`);
    } else if (!found.license && def.license) {
      updateSource(def.id, { license: def.license, format: 'json' });
    }
  }
}

export async function bootstrap(): Promise<void> {
  await ensureBuiltins();
  const work = listSources()
    .filter((source) => source.builtin && !source.paused && snapshotCount(source.id) === 0)
    .map((source) => ({ source }));
  await runPerKey(work, (item) => hostKeyFor(item.source), SWEEP_CONCURRENCY, async ({ source }) => {
    try {
      const requests = buildBackfillRequests(source);
      for (let i = 0; i < requests.length; i++) {
        await runBackfillRequest(source, requests[i], i, requests.length);
      }
      const fresh = getSource(source.id) ?? source;
      const result = await checkSource(fresh);
      console.log(`[bootstrap] ${source.id}: ${result.result} — ${result.message}`);
    } catch (error: any) {
      console.warn(`[bootstrap] ${source.id} failed: ${error?.message ?? error}`);
    }
  });
}

export async function sweepDue(): Promise<CheckResult[]> {
  if (sweeping) return [];
  const due = listDueSources(nowIso());
  if (due.length === 0) return [];
  sweeping = true;
  try {
    // Bounded pool: ≤ SWEEP_CONCURRENCY checks in flight, ≤ 1 per host.
    return await runPerKey(due, hostKeyFor, SWEEP_CONCURRENCY, checkSource);
  } finally {
    sweeping = false;
  }
}

export async function checkAll(): Promise<CheckAllResult> {
  const sources = listSources().filter((source) => !source.paused);
  const results = await runPerKey(sources, hostKeyFor, SWEEP_CONCURRENCY, checkSource);
  return {
    results,
    changed: results.filter((r) => r.result === 'changed').length,
    unchanged: results.filter((r) => r.result === 'unchanged').length,
    errors: results.filter((r) => r.result === 'error').length,
    finishedAt: nowIso(),
  };
}

// ---------- Custom source creation, editing & deletion ----------

function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 28) || 'source'
  );
}

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function parseFormat(value: unknown): SourceFormat {
  return value === 'json' || value === 'csv' || value === 'tsv' ? value : 'auto';
}

function parsePaginationMode(value: unknown): PaginationMode {
  return value === 'socrata' || value === 'ckan' || value === 'offset' ? value : 'none';
}

function parseIgnoredFields(value: unknown): string[] {
  if (Array.isArray(value)) {
    return Array.from(new Set(value.map((v) => cleanText(v, 80)).filter(Boolean))).slice(0, 30);
  }
  if (typeof value === 'string') {
    return Array.from(
      new Set(
        value
          .split(/[,\n]/)
          .map((v) => v.trim().slice(0, 80))
          .filter(Boolean),
      ),
    ).slice(0, 30);
  }
  return [];
}

function clampMaxRecords(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 500;
  return Math.min(5000, Math.max(20, Math.round(n)));
}

export async function createCustomSource(input: Record<string, unknown>): Promise<string> {
  const name = cleanText(input.name, 80);
  if (name.length < 2) throw new InputError('Give the source a name (at least 2 characters).');

  let parsedUrl: URL;
  try {
    parsedUrl = await validatePublicHttpUrl(String(input.url ?? ''));
  } catch (err: any) {
    throw new InputError(err?.message ?? 'Enter a valid public web address.');
  }
  const urlText = parsedUrl.toString();

  const category = CATEGORIES.includes(String(input.category)) ? String(input.category) : 'Other';
  const agency = cleanText(input.agency, 100) || parsedUrl.hostname.replace(/^www\./, '');
  const jurisdiction = cleanText(input.jurisdiction, 80) || 'Public source';
  const format = parseFormat(input.format);
  const paginationMode = parsePaginationMode(input.paginationMode);
  const maxRecords = clampMaxRecords(input.maxRecords);
  const itemsPath = cleanText(input.itemsPath, 120) || null;
  const idField = cleanText(input.idField, 120) || null;
  const titleField = cleanText(input.titleField, 120) || null;
  const ignoredFields = parseIgnoredFields(input.ignoredFields);
  const license = cleanText(input.license, 120);
  const intervalNumber = Number(input.intervalMinutes);
  const intervalMinutes = Number.isFinite(intervalNumber) ? Math.min(1440, Math.max(5, Math.round(intervalNumber))) : 60;

  let fetched: FetchPayloadResult;
  try {
    fetched = await fetchSourcePayload(
      urlText,
      { paginationMode, maxRecords, format, builtin: false },
      MAX_CUSTOM_BYTES,
    );
  } catch (error: any) {
    throw new InputError(error?.message ?? 'Could not fetch that source.');
  }

  let records: NormalizedRecord[];
  let columns: string[];
  let rawFormat: DetectedFormat;
  try {
    rawFormat = detectSourceFormat({
      format,
      contentType: fetched.contentType,
      url: urlText,
      rawText: fetched.rawText,
    });
    const parsed = parseRawPayload(fetched.rawText, rawFormat);
    const normalized = normalizeDataset(
      'generic',
      parsed.raw,
      { parser: 'generic', format, itemsPath, idField, titleField, ignoredFields, maxRecords },
      parsed.headers,
    );
    records = normalized.records;
    columns = normalized.columns;
  } catch (error: any) {
    if (error instanceof SourceFormatError) throw new InputError(error.message);
    throw new InputError('Could not read structured records from that feed.');
  }

  const now = nowIso();
  const id = `custom-${slugify(name)}-${crypto.randomUUID().slice(0, 4)}`;
  const description =
    cleanText(input.description, 360) ||
    `A public ${rawFormat.toUpperCase()} feed from ${parsedUrl.hostname.replace(/^www\./, '')}. Tracking updates across up to ${maxRecords} records.`;

  const source: Source = {
    id,
    name,
    agency,
    jurisdiction,
    category,
    description,
    url: urlText,
    homepage: parsedUrl.origin,
    color: CATEGORY_COLORS[category] ?? CATEGORY_COLORS.Other,
    glyph: CUSTOM_GLYPHS[category] ?? 'feed',
    parser: 'generic',
    format,
    paginationMode,
    maxRecords,
    itemsPath,
    idField,
    titleField,
    ignoredFields,
    license,
    paused: false,
    intervalMinutes,
    builtin: false,
    status: 'live',
    lastCheckedAt: now,
    lastChangedAt: null,
    nextCheckAt: jitteredNextCheck(now, intervalMinutes),
    lastError: null,
    lastResult: 'new',
    createdAt: now,
  };

  insertSource(source);
  insertSnapshot({
    sourceId: id,
    capturedAt: now,
    contentHash: recordsHash(records),
    rawHash: sha256(fetched.rawText),
    schemaHash: computeSchemaHash(columns),
    columns,
    httpStatus: fetched.httpStatus,
    etag: fetched.etag,
    lastModified: fetched.lastModified,
    contentType: fetched.contentType,
    rawFormat,
    recordCount: records.length,
    kind: 'capture',
    note: 'Baseline copy saved when the source was added.',
    records,
    rawText: fetched.rawText,
  });
  console.log(`[source] Added custom source: ${name} (${id}) [${rawFormat}] with ${records.length} records`);
  return id;
}

export async function updateExistingSource(sourceId: string, input: Record<string, unknown>): Promise<SourceSummary> {
  const existing = getSource(sourceId);
  if (!existing) throw new NotFoundError('That source does not exist.');

  const patch: Partial<Source> = {};

  if ('name' in input) {
    const name = cleanText(input.name, 80);
    if (name.length < 2) throw new InputError('Source name must be at least 2 characters.');
    patch.name = name;
  }
  if ('agency' in input) patch.agency = cleanText(input.agency, 100);
  if ('jurisdiction' in input) patch.jurisdiction = cleanText(input.jurisdiction, 80);
  if ('category' in input) {
    const category = String(input.category);
    if (!CATEGORIES.includes(category)) throw new InputError('Choose a valid category.');
    patch.category = category;
  }
  if ('description' in input) patch.description = cleanText(input.description, 360);
  if ('license' in input) patch.license = cleanText(input.license, 120);
  if ('paused' in input) patch.paused = Boolean(input.paused);

  if ('intervalMinutes' in input) {
    const n = Number(input.intervalMinutes);
    if (!Number.isFinite(n)) throw new InputError('Interval must be a number of minutes.');
    patch.intervalMinutes = Math.min(1440, Math.max(5, Math.round(n)));
    patch.nextCheckAt = jitteredNextCheck(nowIso(), patch.intervalMinutes);
  }

  if (!existing.builtin) {
    if ('url' in input && input.url !== existing.url) {
      try {
        const parsed = await validatePublicHttpUrl(String(input.url ?? ''));
        patch.url = parsed.toString();
      } catch (err: any) {
        throw new InputError(err?.message ?? 'Enter a valid public URL.');
      }
    }
    if ('format' in input) patch.format = parseFormat(input.format);
    if ('paginationMode' in input) patch.paginationMode = parsePaginationMode(input.paginationMode);
    if ('maxRecords' in input) patch.maxRecords = clampMaxRecords(input.maxRecords);
    if ('itemsPath' in input) patch.itemsPath = cleanText(input.itemsPath, 120) || null;
    if ('idField' in input) patch.idField = cleanText(input.idField, 120) || null;
    if ('titleField' in input) patch.titleField = cleanText(input.titleField, 120) || null;
  }

  if ('ignoredFields' in input) {
    patch.ignoredFields = parseIgnoredFields(input.ignoredFields);
  }

  updateSource(sourceId, patch);
  const updated = getSource(sourceId);
  if (!updated) throw new NotFoundError('That source does not exist.');
  return summarizeSource(updated);
}

export function deleteCustomSource(sourceId: string): void {
  const existing = getSource(sourceId);
  if (!existing) throw new NotFoundError('That source does not exist.');
  if (existing.builtin) {
    throw new InputError('Built-in observatory sources cannot be deleted. You can pause them instead.');
  }
  deleteSourceRecord(sourceId);
}

// ---------- Query Builders ----------

export function buildOverview(): OverviewData {
  const now = new Date();
  const nowString = now.toISOString();
  const sources = listSourceSummaries(now);
  const days = 14;
  const keys = dayKeys(days, now);
  const activityRows = db
    .query(
      `SELECT substr(detected_at, 1, 10) AS day, SUM(added) AS added, SUM(modified) AS modified, SUM(removed) AS removed
       FROM changes WHERE detected_at >= ? GROUP BY day`,
    )
    .all(`${keys[0]}T00:00:00.000Z`) as any[];
  const activityMap = new Map(activityRows.map((row) => [row.day, row]));
  const activity: DailyActivity[] = keys.map((date) => {
    const row = activityMap.get(date) ?? { added: 0, modified: 0, removed: 0 };
    const added = row.added ?? 0;
    const modified = row.modified ?? 0;
    const removed = row.removed ?? 0;
    return { date, added, modified, removed, total: added + modified + removed };
  });

  const weekAgo = new Date(now.getTime() - 7 * 86400000).toISOString();
  const dayAgo = new Date(now.getTime() - 86400000).toISOString();
  const changeCount = db.query('SELECT COUNT(*) AS n FROM changes').get() as any;
  const week = db
    .query(
      `SELECT COUNT(*) AS events, COALESCE(SUM(added), 0) AS added, COALESCE(SUM(modified), 0) AS modified, COALESCE(SUM(removed), 0) AS removed
       FROM changes WHERE detected_at >= ?`,
    )
    .get(weekAgo) as any;
  const day = db.query('SELECT COUNT(*) AS n FROM changes WHERE detected_at >= ?').get(dayAgo) as any;
  const snap = db.query('SELECT COUNT(*) AS n, COALESCE(SUM(raw_bytes), 0) AS bytes FROM snapshots').get() as any;

  const nextTimes = sources
    .filter((s) => !s.paused)
    .map((s) => s.nextCheckAt)
    .filter((value): value is string => Boolean(value))
    .sort();

  return {
    generatedAt: nowString,
    nextSweepAt: nextTimes[0] ?? null,
    totals: {
      sources: sources.length,
      healthySources: sources.filter((s) => s.status === 'live').length,
      snapshots: snap?.n ?? 0,
      changes: changeCount?.n ?? 0,
      changes7d: week?.events ?? 0,
      changes24h: day?.n ?? 0,
      added: week?.added ?? 0,
      modified: week?.modified ?? 0,
      removed: week?.removed ?? 0,
      recordsTracked: sources.reduce((sum, s) => sum + s.recordCount, 0),
      storedBytes: snap?.bytes ?? 0,
    },
    activity,
    recentChanges: listChanges({ limit: 5 }),
    // Full summaries (14-day series, descriptions, …) are ~10x larger and
    // the overview only renders status pins, glyphs and record counts.
    sources: sources.map((s) => ({
      id: s.id,
      name: s.name,
      status: s.status,
      paused: s.paused,
      glyph: s.glyph,
      color: s.color,
      jurisdiction: s.jurisdiction,
      recordCount: s.recordCount,
      snapshotCount: s.snapshotCount,
      todayChanges: s.changeDays[s.changeDays.length - 1]?.total ?? 0,
    })),
  };
}

export function getSourceDetailOrThrow(id: string) {
  const detail = getSourceDetail(id);
  if (!detail) throw new NotFoundError('That source does not exist.');
  return detail;
}

export function getSnapshotMetaById(snapshotId: number): SnapshotMeta | null {
  const row = getSnapshotRow(snapshotId);
  if (!row) return null;
  const list = listSnapshotsForSource(row.source_id);
  return list.find((item) => item.id === snapshotId) ?? null;
}

export function buildSnapshotDetail(snapshotId: number): SnapshotDetail {
  const row = getSnapshotRow(snapshotId);
  if (!row) throw new NotFoundError('That snapshot does not exist.');
  const source = getSource(row.source_id);
  const meta = getSnapshotMetaById(snapshotId);
  if (!source || !meta) throw new NotFoundError('That snapshot does not exist.');
  let records: NormalizedRecord[] = [];
  try {
    records = JSON.parse(row.records_json);
  } catch {
    records = [];
  }
  const fullRaw = readSnapshotRawText(row);
  const previewLimit = 120_000;
  const rawTruncated = fullRaw.length > previewLimit;
  return {
    ...meta,
    source,
    records,
    rawText: rawTruncated ? fullRaw.slice(0, previewLimit) : fullRaw,
    rawTruncated,
  };
}

export function buildProvenanceManifest(snapshotId: number): ProvenanceManifest {
  const row = getSnapshotRow(snapshotId);
  if (!row) throw new NotFoundError('That snapshot does not exist.');
  const source = getSource(row.source_id);
  if (!source) throw new NotFoundError('That source does not exist.');
  const rawText = readSnapshotRawText(row);
  const rawSha = row.raw_hash ?? (rawText ? sha256(rawText) : null);
  let columns: string[] = [];
  try {
    columns = JSON.parse(row.columns_json || '[]');
  } catch {
    columns = [];
  }
  return {
    manifestVersion: '1.0',
    generatedAt: nowIso(),
    snapshotId: row.id,
    version: row.version,
    source: {
      id: source.id,
      name: source.name,
      agency: source.agency,
      jurisdiction: source.jurisdiction,
      license: source.license,
      url: source.url,
      homepage: source.homepage,
    },
    fetch: {
      capturedAt: row.captured_at,
      kind: row.kind,
      httpStatus: row.http_status ?? null,
      contentType: row.content_type ?? null,
      etag: row.etag ?? null,
      lastModified: row.last_modified ?? null,
      rawFormat: row.raw_format || 'json',
      rawBytes: row.raw_bytes,
      rawSha256: rawSha,
    },
    normalized: {
      recordCount: row.record_count,
      recordsSha256: row.content_hash,
      schemaSha256: row.schema_hash ?? null,
      columns,
    },
  };
}

export function buildCompare(fromId: number, toId: number): CompareResult {
  const fromRow = getSnapshotRow(fromId);
  const toRow = getSnapshotRow(toId);
  if (!fromRow) throw new NotFoundError('The "before" snapshot does not exist.');
  if (!toRow) throw new NotFoundError('The "after" snapshot does not exist.');
  if (fromRow.source_id !== toRow.source_id) {
    throw new InputError('Only two versions of the same source can be compared.');
  }
  const source = getSource(fromRow.source_id);
  if (!source) throw new NotFoundError('That source does not exist.');
  const from = getSnapshotMetaById(fromId);
  const to = getSnapshotMetaById(toId);
  if (!from || !to) throw new NotFoundError('That snapshot does not exist.');

  let before: NormalizedRecord[] = [];
  let after: NormalizedRecord[] = [];
  let beforeColumns: string[] = [];
  let afterColumns: string[] = [];
  try {
    before = JSON.parse(fromRow.records_json);
    after = JSON.parse(toRow.records_json);
    beforeColumns = JSON.parse(fromRow.columns_json || '[]');
    afterColumns = JSON.parse(toRow.columns_json || '[]');
  } catch {
    throw new InputError('A snapshot copy could not be read.');
  }
  const diff = diffRecords(before, after, { beforeColumns, afterColumns });
  const summary: SourceSummary = summarizeSource(source);
  return {
    source: summary,
    from,
    to,
    summary: { added: diff.added, removed: diff.removed, modified: diff.modified, total: diff.total },
    schemaChanges: diff.schemaChanges,
    items: diff.items,
  };
}

export function listRecentChanges(limit = 300): ChangeEvent[] {
  return listChanges({ limit });
}

export function isSourceLocked(id: string): boolean {
  return locks.has(id);
}
