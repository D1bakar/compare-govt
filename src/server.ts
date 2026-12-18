import path from 'node:path';
import fs from 'node:fs';
import type { ChangeType } from './shared';
import {
  createAlertRule,
  deleteAlert,
  deliverAlert,
  getAlert,
  listAlertDeliveries,
  listAlerts,
  updateAlert,
} from './server/alerts';
import {
  InputError,
  NotFoundError,
  bootstrap,
  buildCompare,
  buildOverview,
  buildProvenanceManifest,
  buildSnapshotDetail,
  checkAll,
  checkSource,
  createCustomSource,
  deleteCustomSource,
  getSourceDetailOrThrow,
  listRecentChanges,
  sweepDue,
  updateExistingSource,
} from './server/collector';
import {
  getSnapshotRow,
  getSource,
  listAllSnapshots,
  listChanges,
  listSourceSummaries,
  searchHistoricalRecords,
  searchSourceLatestRecords,
} from './server/db';
import { exportCompareAsCsv, sha256 } from './server/diff';
import { UnsafeUrlError, validatePublicHttpUrl } from './server/security';
import { readSnapshotRawText } from './server/storage';

const PORT = Number(process.env.PORT ?? 8787);
const HOST = '127.0.0.1';
const DIST = path.join(import.meta.dir, '..', 'dist');
const INDEX = path.join(DIST, 'index.html');

function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers,
    },
  });
}

function errorResponse(error: unknown): Response {
  if (error instanceof InputError || error instanceof UnsafeUrlError) {
    return json({ error: error.message }, 422);
  }
  if (error instanceof NotFoundError) return json({ error: error.message }, 404);
  console.error('[api] Unhandled error:', error);
  return json({ error: 'Something went wrong on the server. Try again.' }, 500);
}

function intParam(value: string | null, name: string): number {
  const parsed = Number(value);
  if (!value || !Number.isInteger(parsed) || parsed <= 0) {
    throw new InputError(`The "${name}" parameter must be a positive integer id.`);
  }
  return parsed;
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object');
    return body as Record<string, unknown>;
  } catch {
    throw new InputError('Send a valid JSON request body.');
  }
}

export async function handleApi(request: Request, url: URL): Promise<Response> {
  const method = request.method.toUpperCase();
  const pathname = url.pathname;

  try {
    if (pathname === '/api/health' && method === 'GET') {
      return json({ ok: true, time: new Date().toISOString() });
    }

    if (pathname === '/api/overview' && method === 'GET') {
      return json(buildOverview());
    }

    if (pathname === '/api/sources' && method === 'GET') {
      // Optional pagination: ?limit=&offset= returns a slice plus X-Total-Count.
      // Without params the full list is returned (backwards compatible).
      const limitParam = url.searchParams.get('limit');
      const offsetParam = url.searchParams.get('offset');
      if (limitParam === null && offsetParam === null) return json(listSourceSummaries());
      const all = listSourceSummaries();
      const start = Math.max(0, Number(offsetParam) || 0);
      const size = Math.min(500, Math.max(1, Number(limitParam) || 100));
      return json(all.slice(start, start + size), 200, { 'X-Total-Count': String(all.length) });
    }

    if (pathname === '/api/sources' && method === 'POST') {
      const body = await readJsonBody(request);
      const id = await createCustomSource(body);
      return json({ id }, 201);
    }

    if (pathname === '/api/sources/check-all' && method === 'POST') {
      return json(await checkAll());
    }

    const sourceCheck = pathname.match(/^\/api\/sources\/([^/]+)\/check$/);
    if (sourceCheck && method === 'POST') {
      const source = getSource(decodeURIComponent(sourceCheck[1]));
      if (!source) throw new NotFoundError('That source does not exist.');
      return json(await checkSource(source));
    }

    const sourceRecords = pathname.match(/^\/api\/sources\/([^/]+)\/records$/);
    if (sourceRecords && method === 'GET') {
      const id = decodeURIComponent(sourceRecords[1]);
      if (!getSource(id)) throw new NotFoundError('That source does not exist.');
      const q = url.searchParams.get('q') ?? '';
      const page = Number(url.searchParams.get('page') ?? 1);
      const limit = Number(url.searchParams.get('limit') ?? 25);
      return json(searchSourceLatestRecords(id, { q, page, limit }));
    }

    const sourceMatch = pathname.match(/^\/api\/sources\/([^/]+)$/);
    if (sourceMatch) {
      const id = decodeURIComponent(sourceMatch[1]);
      if (method === 'GET') {
        return json(getSourceDetailOrThrow(id));
      }
      if (method === 'PATCH') {
        const body = await readJsonBody(request);
        return json(await updateExistingSource(id, body));
      }
      if (method === 'DELETE') {
        deleteCustomSource(id);
        return json({ deleted: true, id });
      }
    }

    if (pathname === '/api/changes' && method === 'GET') {
      const sourceId = url.searchParams.get('source') || undefined;
      const limit = Number(url.searchParams.get('limit') ?? 300);
      return json(listChanges({ sourceId, limit: Number.isFinite(limit) ? limit : 300 }));
    }

    if (pathname === '/api/changes/recent' && method === 'GET') {
      return json(listRecentChanges(20));
    }

    if (pathname === '/api/snapshots' && method === 'GET') {
      const sourceId = url.searchParams.get('source') || undefined;
      return json(listAllSnapshots(sourceId));
    }

    const snapshotDownload = pathname.match(/^\/api\/snapshots\/(\d+)\/download$/);
    if (snapshotDownload && method === 'GET') {
      const row = getSnapshotRow(Number(snapshotDownload[1]));
      if (!row) throw new NotFoundError('That snapshot does not exist.');
      const source = getSource(row.source_id);
      const rawText = readSnapshotRawText(row);
      const fmt = row.raw_format === 'csv' || row.raw_format === 'tsv' ? row.raw_format : 'json';
      const contentType =
        fmt === 'csv'
          ? 'text/csv; charset=utf-8'
          : fmt === 'tsv'
            ? 'text/tab-separated-values; charset=utf-8'
            : 'application/json; charset=utf-8';
      const filename = `civicdata-${row.source_id}-v${row.version}.${fmt}`;
      return new Response(rawText, {
        status: 200,
        headers: {
          'content-type': contentType,
          'content-disposition': `attachment; filename="${filename}"`,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'x-source-url': source ? source.url : '',
          'x-raw-sha256': row.raw_hash ?? sha256(rawText),
          'x-records-sha256': row.content_hash,
        },
      });
    }

    const snapshotManifest = pathname.match(/^\/api\/snapshots\/(\d+)\/manifest$/);
    if (snapshotManifest && method === 'GET') {
      const id = Number(snapshotManifest[1]);
      const manifest = buildProvenanceManifest(id);
      const headers: Record<string, string> = {};
      if (url.searchParams.get('download') === '1') {
        headers['content-disposition'] = `attachment; filename="civicdata-${manifest.source.id}-v${manifest.version}-manifest.json"`;
      }
      return json(manifest, 200, headers);
    }

    const snapshotMatch = pathname.match(/^\/api\/snapshots\/(\d+)$/);
    if (snapshotMatch && method === 'GET') {
      return json(buildSnapshotDetail(Number(snapshotMatch[1])));
    }

    if (pathname === '/api/compare/export' && method === 'GET') {
      const from = intParam(url.searchParams.get('from'), 'from');
      const to = intParam(url.searchParams.get('to'), 'to');
      const format = url.searchParams.get('format') === 'json' ? 'json' : 'csv';
      const rawType = url.searchParams.get('type') ?? 'all';
      const typeFilter: ChangeType | 'all' =
        rawType === 'added' || rawType === 'modified' || rawType === 'removed' ? rawType : 'all';

      const compare = buildCompare(from, to);
      const baseName = `civicdata-${compare.source.id}-v${compare.from.version}-to-v${compare.to.version}-diff`;

      if (format === 'json') {
        const filteredItems =
          typeFilter === 'all' ? compare.items : compare.items.filter((item) => item.type === typeFilter);
        return json(
          {
            source: {
              id: compare.source.id,
              name: compare.source.name,
              url: compare.source.url,
              license: compare.source.license,
            },
            fromVersion: compare.from.version,
            toVersion: compare.to.version,
            fromCapturedAt: compare.from.capturedAt,
            toCapturedAt: compare.to.capturedAt,
            summary: compare.summary,
            schemaChanges: compare.schemaChanges,
            items: filteredItems,
          },
          200,
          { 'content-disposition': `attachment; filename="${baseName}.json"` },
        );
      }

      const csv = exportCompareAsCsv(compare, typeFilter);
      return new Response(csv, {
        status: 200,
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': `attachment; filename="${baseName}.csv"`,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        },
      });
    }

    if (pathname === '/api/compare' && method === 'GET') {
      const from = intParam(url.searchParams.get('from'), 'from');
      const to = intParam(url.searchParams.get('to'), 'to');
      return json(buildCompare(from, to));
    }

    if (pathname === '/api/search' && method === 'GET') {
      const q = (url.searchParams.get('q') ?? '').trim();
      if (q.length < 2) {
        throw new InputError('Enter at least 2 characters to search archived records.');
      }
      const sourceId = url.searchParams.get('source') || undefined;
      const limit = Number(url.searchParams.get('limit') ?? 40);
      return json({
        query: q,
        hits: searchHistoricalRecords(q, { sourceId, limit: Number.isFinite(limit) ? limit : 40 }),
      });
    }

    if (pathname === '/api/alerts/deliveries' && method === 'GET') {
      const sourceId = url.searchParams.get('source') || undefined;
      const limit = Number(url.searchParams.get('limit') ?? 50);
      return json(listAlertDeliveries({ sourceId, limit: Number.isFinite(limit) ? limit : 50 }));
    }

    if (pathname === '/api/alerts' && method === 'GET') {
      const sourceId = url.searchParams.get('source') || undefined;
      return json(listAlerts(sourceId));
    }

    if (pathname === '/api/alerts' && method === 'POST') {
      const body = await readJsonBody(request);
      try {
        const created = await createAlertRule(body);
        return json(created, 201);
      } catch (err: any) {
        if (err instanceof UnsafeUrlError) throw err;
        throw new InputError(err?.message ?? 'Could not create alert rule.');
      }
    }

    const alertTest = pathname.match(/^\/api\/alerts\/(\d+)\/test$/);
    if (alertTest && method === 'POST') {
      const rule = getAlert(Number(alertTest[1]));
      if (!rule) throw new NotFoundError('That alert rule does not exist.');
      const source = getSource(rule.sourceId);
      if (!source) throw new NotFoundError('That source does not exist.');
      const delivery = await deliverAlert(rule, source, null, { isTest: true });
      return json(delivery);
    }

    const alertMatch = pathname.match(/^\/api\/alerts\/(\d+)$/);
    if (alertMatch) {
      const id = Number(alertMatch[1]);
      const existing = getAlert(id);
      if (!existing) throw new NotFoundError('That alert rule does not exist.');
      if (method === 'PATCH') {
        const body = await readJsonBody(request);
        const patch: Parameters<typeof updateAlert>[1] = {};
        if ('enabled' in body) patch.enabled = Boolean(body.enabled);
        if ('notifyOnSchema' in body) patch.notifyOnSchema = Boolean(body.notifyOnSchema);
        if ('ignoreRemovedOnly' in body) patch.ignoreRemovedOnly = Boolean(body.ignoreRemovedOnly);
        if ('minSeverity' in body) {
          if (body.minSeverity !== 'low' && body.minSeverity !== 'medium' && body.minSeverity !== 'high') {
            throw new InputError('Invalid severity level.');
          }
          patch.minSeverity = body.minSeverity;
        }
        if ('target' in body && existing.channel === 'webhook') {
          const safeUrl = await validatePublicHttpUrl(String(body.target ?? ''));
          patch.target = safeUrl.toString();
        }
        updateAlert(id, patch);
        return json(getAlert(id));
      }
      if (method === 'DELETE') {
        deleteAlert(id);
        return json({ deleted: true, id });
      }
    }

    return json({ error: 'API route not found.' }, 404);
  } catch (error) {
    return errorResponse(error);
  }
}

function serveIndex(): Response {
  const file = Bun.file(INDEX);
  return new Response(file, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' },
  });
}

const MIME_OVERRIDES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

async function handleStatic(request: Request, url: URL): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405 });
  }
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return new Response('Bad request', { status: 400 });
  }
  if (pathname === '/' || pathname === '/index.html') return serveIndex();

  const relative = pathname.replace(/^\/+/, '');
  const candidate = path.resolve(DIST, relative);
  if (!candidate.startsWith(path.resolve(DIST) + path.sep)) {
    return new Response('Not found', { status: 404 });
  }
  const file = Bun.file(candidate);
  if (await file.exists()) {
    const ext = path.extname(candidate).toLowerCase();
    const headers: Record<string, string> = {
      'content-type': (MIME_OVERRIDES[ext] ?? file.type) || 'application/octet-stream',
      'cache-control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    };
    return new Response(file, { headers });
  }
  // Client-side routes fall back to the app shell. Missing files still return 404.
  if (!path.extname(pathname)) return serveIndex();
  return new Response('Not found', { status: 404 });
}

if (import.meta.main) {
  if (!fs.existsSync(INDEX)) {
    console.error('Missing dist/index.html. Run "bun run build" before starting the server.');
    process.exit(1);
  }

  console.log('[startup] Preparing archive and built-in sources…');
  await bootstrap();

  const server = Bun.serve({
    hostname: HOST,
    port: PORT,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname.startsWith('/api/')) return handleApi(request, url);
      return handleStatic(request, url);
    },
  });

  console.log(`CivicData Observatory is running at http://${HOST}:${server.port}`);

  const timer = setInterval(async () => {
    try {
      const results = await sweepDue();
      const changed = results.filter((r) => r.result === 'changed' || r.result === 'error');
      if (changed.length > 0) {
        for (const item of changed) console.log(`[scheduler] ${item.sourceName}: ${item.message}`);
      }
    } catch (error) {
      console.error('[scheduler] Sweep failed:', error);
    }
  }, 20_000);
  timer.unref();
}
