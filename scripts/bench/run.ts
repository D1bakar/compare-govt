/**
 * Phase 0 baseline benchmark for CivicData Observatory.
 *
 * Measures the three things that decide whether the current architecture
 * survives 1,000+ sources / millions of records:
 *
 *   1. storage  — DB + raw archive bytes per stored record
 *   2. sweep    — wall time of an unbounded Promise.all ingest over all
 *                 seeded sources (mirrors sweepDue) + event-loop lag probe
 *   3. api      — p50/p95 latency of the hot read endpoints via handleApi
 *
 * Usage:
 *   bun run bench:seed -- --sources 500 --records 500 --snapshots 3
 *   bun run bench -- --iters 30 --sweep-sources 1000 --write
 *
 * Reads bench/scratch/manifest.json (written by seed.ts) so it replays the
 * exact same record history the seed stored. Never touches data/ because
 * OBS_DATA_DIR is set before any server module loads.
 */
import fs from 'node:fs';
import path from 'node:path';

import { buildVersion, hasFlag, payloadText, readNumberArg, readStringArg, sourceIndexFor } from './fixture';

const dataDir = path.resolve(readStringArg('data-dir', path.join('bench', 'scratch')));
const iters = Math.max(5, readNumberArg('iters', 30));
const sweepCap = Math.max(1, readNumberArg('sweep-sources', 1000));
const writeReport = hasFlag('write');
const runSweep = !hasFlag('no-sweep');
const runApi = !hasFlag('no-api');

const manifestPath = path.join(dataDir, 'manifest.json');
if (!fs.existsSync(manifestPath)) {
  console.error(`No manifest at ${manifestPath}. Run "bun run bench:seed" first.`);
  process.exit(1);
}
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
  seed: number;
  sources: number;
  records: number;
  versions: number;
  stats?: { snapshots: number; storedRecords: number; dbBytes: number; rawBytes: number };
};

process.env.OBS_DATA_DIR = dataDir;

const { DB_PATH, db, listSources } = await import('../../src/server/db');
const { ingestPayload } = await import('../../src/server/collector');
const { handleApi } = await import('../../src/server');
const { runPerKey } = await import('../../src/server/pool');

// ---------- helpers ----------

function fileSize(file: string): number {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

function dirSize(dir: string): number {
  let total = 0;
  const walk = (current: string) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else total += fileSize(full);
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return total;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx];
}

function stats(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const mean = sorted.reduce((sum, v) => sum + v, 0) / Math.max(1, sorted.length);
  return {
    p50: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    mean,
    max: sorted[sorted.length - 1] ?? 0,
  };
}

function fmtMs(v: number): string {
  return v >= 100 ? `${v.toFixed(0)}ms` : v >= 1 ? `${v.toFixed(1)}ms` : `${(v * 1000).toFixed(0)}µs`;
}

function fmtBytes(v: number): string {
  if (v >= 1024 * 1024 * 1024) return `${(v / 1024 / 1024 / 1024).toFixed(2)} GiB`;
  if (v >= 1024 * 1024) return `${(v / 1024 / 1024).toFixed(1)} MiB`;
  return `${(v / 1024).toFixed(1)} KiB`;
}

/** Samples event-loop stall while a blocking workload runs. */
function startLagProbe(intervalMs = 25) {
  let last = performance.now();
  const lags: number[] = [];
  const timer = setInterval(() => {
    const now = performance.now();
    lags.push(now - last - intervalMs);
    last = now;
  }, intervalMs);
  timer.unref();
  return {
    stop() {
      clearInterval(timer);
      const s = stats(lags);
      return { maxLagMs: s.max, meanLagMs: s.mean, samples: lags.length };
    },
  };
}

interface BenchRow {
  name: string;
  value: string;
  detail: string;
}

const rows: BenchRow[] = [];
const notes: string[] = [];

// ---------- 1. storage ----------

const sources = listSources();
const snapStats = db
  .query('SELECT COUNT(*) AS snapshots, COALESCE(SUM(record_count), 0) AS stored FROM snapshots')
  .get() as { snapshots: number; stored: number };
const dbBytes = fileSize(DB_PATH) + fileSize(`${DB_PATH}-wal`) + fileSize(`${DB_PATH}-shm`);
const rawBytes = dirSize(path.join(dataDir, 'raw'));
const stored = Math.max(1, snapStats.stored);

rows.push({ name: 'sources seeded', value: String(sources.length), detail: `manifest: ${manifest.sources}` });
rows.push({ name: 'snapshots stored', value: snapStats.snapshots.toLocaleString('en-US'), detail: '' });
rows.push({ name: 'record copies stored', value: snapStats.stored.toLocaleString('en-US'), detail: '' });
rows.push({ name: 'sqlite bytes/record', value: String(Math.round(dbBytes / stored)), detail: fmtBytes(dbBytes) + ' total' });
rows.push({ name: 'raw gzip bytes/record', value: String(Math.round(rawBytes / stored)), detail: fmtBytes(rawBytes) + ' total' });
rows.push({
  name: 'total on-disk bytes/record',
  value: String(Math.round((dbBytes + rawBytes) / stored)),
  detail: fmtBytes(dbBytes + rawBytes),
});

// ---------- 2. sweep (mirrors sweepDue's unbounded Promise.all) ----------

interface SweepResult {
  wallMs: number;
  lagMaxMs: number;
  lagMeanMs: number;
  changed: number;
  same: number;
}

async function runSweepPass(
  label: string,
  payloads: { source: (typeof sources)[number]; text: string }[],
  pooled = false,
): Promise<SweepResult> {
  const probe = startLagProbe();
  const t0 = performance.now();
  const ingest = (item: { source: (typeof sources)[number]; text: string }) =>
    ingestPayload(item.source, {
      rawText: item.text,
      capturedAt: new Date().toISOString(),
      detectedAt: new Date().toISOString(),
      kind: 'capture',
      note: null,
      httpStatus: 200,
      url: item.source.url,
    });
  // Legacy = the pre-Phase-1 sweepDue shape (unbounded Promise.all);
  // pooled = current code: runPerKey with 16 slots, one check per host.
  const results = pooled
    ? await runPerKey(
        payloads,
        (item) => {
          try {
            return new URL(item.source.url).host.toLowerCase();
          } catch {
            return item.source.id;
          }
        },
        16,
        async (item) => {
          const result = ingest(item);
          // Model the macrotask yield a real checkSource gets from awaiting
          // fetch. Without it a pool of synchronous tasks chains microtasks
          // forever and timers (like the lag probe) never run between items.
          await new Promise<void>((resolve) => setImmediate(resolve));
          return result;
        },
      )
    : await Promise.all(payloads.map(ingest));
  const wallMs = performance.now() - t0;
  // The sweep above blocks the event loop synchronously, so the interval
  // callback is still queued: yield a macrotask before reading the probe.
  await new Promise((resolve) => setTimeout(resolve, 60));
  const lag = probe.stop();
  const changed = results.filter((r) => r.status === 'changed').length;
  const same = results.filter((r) => r.status === 'same').length;
  console.log(
    `  sweep [${label}]: ${payloads.length} sources in ${fmtMs(wallMs)} (max lag ${fmtMs(lag.maxLagMs)})`,
  );
  return { wallMs, lagMaxMs: lag.maxLagMs, lagMeanMs: lag.meanLagMs, changed, same };
}

function buildPayloads(version: number): { source: (typeof sources)[number]; text: string }[] {
  return sources.slice(0, sweepCap).flatMap((source) => {
    const index = sourceIndexFor(source.id);
    if (index === null) return [];
    const recs = buildVersion(manifest.seed, index, manifest.records, version);
    return [{ source, text: payloadText(recs) }];
  });
}

let sweepA: SweepResult | null = null;
let sweepB: SweepResult | null = null;
let sweepC: SweepResult | null = null;
if (runSweep) {
  console.log('Running sweep benchmark…');
  // What a real check would fetch next: version K+1 for every source.
  const payloads = buildPayloads(manifest.versions + 1);
  sweepA = await runSweepPass('changed, legacy', payloads);
  // Re-ingesting the identical payloads exercises the hash short-circuit path.
  sweepB = await runSweepPass('no-op, legacy', payloads);
  // Fresh version K+2 through the current pooled scheduler.
  sweepC = await runSweepPass('changed, pooled', buildPayloads(manifest.versions + 2), true);
  rows.push({
    name: 'sweep wall (changed, legacy)',
    value: fmtMs(sweepA.wallMs),
    detail: `${sweepA.changed} changed, max event-loop lag ${fmtMs(sweepA.lagMaxMs)}`,
  });
  rows.push({
    name: 'sweep wall (changed, pooled)',
    value: fmtMs(sweepC.wallMs),
    detail: `${sweepC.changed} changed, max lag ${fmtMs(sweepC.lagMaxMs)} · 16 slots, 1/host`,
  });
  rows.push({
    name: 'sweep wall (no-op, legacy)',
    value: fmtMs(sweepB.wallMs),
    detail: `${sweepB.same} hash-matched, max lag ${fmtMs(sweepB.lagMaxMs)}`,
  });
  rows.push({
    name: 'event-loop stall (legacy sweep)',
    value: fmtMs(sweepA.lagMaxMs),
    detail: `mean ${fmtMs(sweepA.lagMeanMs)} — API is frozen this long`,
  });
  rows.push({
    name: 'event-loop stall (pooled sweep)',
    value: fmtMs(sweepC.lagMaxMs),
    detail: `mean ${fmtMs(sweepC.lagMeanMs)} — worst single-source hiccup`,
  });
  if (sweepC.wallMs > 0) {
    rows.push({
      name: 'sources/sec (pooled, changed)',
      value: (sources.slice(0, sweepCap).length / (sweepC.wallMs / 1000)).toFixed(1),
      detail: '',
    });
  }
}

// ---------- 3. API p95 via handleApi ----------

async function benchRoute(name: string, route: string): Promise<void> {
  const url = new URL(route, 'http://bench.local');
  const request = new Request(url);
  const samples: number[] = [];
  let badStatus: string | null = null;
  for (let i = 0; i < iters + 3; i++) {
    const t0 = performance.now();
    const response = await handleApi(request, url);
    const ms = performance.now() - t0;
    if (!response.ok && badStatus === null) badStatus = `${response.status} ${route}`;
    if (i >= 3) samples.push(ms); // 3 warmup iterations
    void response.body?.cancel();
  }
  const s = stats(samples);
  rows.push({ name: `api ${name}`, value: fmtMs(s.p95), detail: `p50 ${fmtMs(s.p50)} · mean ${fmtMs(s.mean)} · n=${samples.length}` });
  if (badStatus) notes.push(`WARN ${badStatus} returned non-2xx`);
}

if (runApi && sources.length > 0) {
  console.log('Running API latency benchmark…');
  await benchRoute('/api/sources', '/api/sources');
  await benchRoute('/api/overview', '/api/overview');

  // Search term taken from real seeded data so the match set is non-empty.
  const sampleRow = db
    .query(`SELECT records_json FROM snapshots ORDER BY id DESC LIMIT 1`)
    .get() as { records_json: string } | null;
  let term = 'permit';
  if (sampleRow) {
    try {
      const parsed = JSON.parse(sampleRow.records_json) as { title?: string }[];
      const word = parsed[0]?.title?.split(/\s+/).find((w) => w.length > 4);
      if (word) term = word.toLowerCase();
    } catch {
      // keep default term
    }
  }
  await benchRoute('/api/search', `/api/search?q=${encodeURIComponent(term)}&limit=40`);

  // Two versions of the SAME source (compare rejects cross-source pairs).
  const pair = db
    .query(
      `SELECT id FROM snapshots
       WHERE source_id = (SELECT source_id FROM snapshots GROUP BY source_id HAVING COUNT(*) >= 2 ORDER BY source_id LIMIT 1)
       ORDER BY version DESC LIMIT 2`,
    )
    .all() as { id: number }[];
  if (pair.length === 2) {
    await benchRoute('/api/compare', `/api/compare?from=${pair[1].id}&to=${pair[0].id}`);
  }
  await benchRoute('/api/…/records', `/api/sources/${sources[0].id}/records?limit=25`);
}

// ---------- report ----------

const title = `Baseline benchmark — ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`;
console.log('');
console.log(title);
console.log('─'.repeat(72));
for (const row of rows) {
  console.log(`  ${row.name.padEnd(32)} ${row.value.padStart(10)}   ${row.detail}`);
}
console.log('─'.repeat(72));
console.log(
  `  params: ${manifest.sources} sources × ${manifest.records} records × ${manifest.versions} snapshots · iters=${iters} · sweepCap=${sweepCap}`,
);
for (const note of notes) console.log(`  ${note}`);

if (writeReport) {
  const reportPath = path.resolve('docs', 'benchmarks.md');
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  const block = [
    ``,
    `## ${title}`,
    ``,
    `Parameters: \`${manifest.sources}\` sources × \`${manifest.records}\` records × \`${manifest.versions}\` snapshots, \`--iters ${iters}\`, \`--sweep-sources ${sweepCap}\`.`,
    ``,
    `| Metric | Value | Detail |`,
    `| --- | ---: | --- |`,
    ...rows.map((r) => `| ${r.name} | ${r.value} | ${r.detail} |`),
    ``,
    ...notes.map((n) => `> ${n}`),
    ``,
  ].join('\n');
  fs.appendFileSync(reportPath, block);
  console.log(`  appended to ${reportPath}`);
}
