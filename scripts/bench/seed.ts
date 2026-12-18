/**
 * Synthetic scale fixture for benchmarks.
 *
 * Seeds a scratch SQLite database with N sources × M records × K snapshots
 * through the real ingestion path (ingestPayload → diff → insertSnapshot),
 * so the data layout, hashes and raw gzip files match production exactly.
 * Deterministic: the same flags always produce the same data.
 *
 * Usage:
 *   bun run bench:seed -- --sources 200 --records 1000 --snapshots 4
 *   bun run bench:seed -- --force        (wipe scratch dir first, default)
 *   bun run bench:seed -- --append       (keep existing scratch data)
 *
 * The scratch directory defaults to bench/scratch (gitignored) and is only
 * used because OBS_DATA_DIR is set before any server module loads.
 */
import fs from 'node:fs';
import path from 'node:path';

import {
  buildVersion,
  hasFlag,
  makeSource,
  payloadText,
  readNumberArg,
  readStringArg,
  sourceIdFor,
} from './fixture';

const sources = Math.max(1, readNumberArg('sources', 200));
const records = Math.max(10, readNumberArg('records', 1000));
const versions = Math.max(1, readNumberArg('snapshots', 4));
const seed = readNumberArg('seed', 1337);
const dataDir = path.resolve(readStringArg('data-dir', path.join('bench', 'scratch')));
const append = hasFlag('append');

if (!append) fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });

// Must be set before server modules load: db.ts/storage.ts read it at import time.
process.env.OBS_DATA_DIR = dataDir;

const { DB_PATH, db, getSource, insertSource } = await import('../../src/server/db');
const { ingestPayload } = await import('../../src/server/collector');

const started = performance.now();
let snapshotsWritten = 0;
let snapshotsSkipped = 0;

for (let index = 0; index < sources; index++) {
  const id = sourceIdFor(index);
  const source = makeSource(index, seed, records);
  const existing = getSource(id);
  if (existing) {
    if (!append) throw new Error(`Source ${id} already exists; run without --append to start fresh.`);
  } else {
    insertSource(source);
  }

  for (let version = 1; version <= versions; version++) {
    const recs = buildVersion(seed, index, records, version);
    const capturedAt = new Date(Date.UTC(2026, 0, 1, 0, version, index % 60)).toISOString();
    const result = ingestPayload(source, {
      rawText: payloadText(recs),
      capturedAt,
      detectedAt: capturedAt,
      kind: 'capture',
      note: null,
      httpStatus: 200,
      url: source.url,
    });
    if (result.status === 'same') snapshotsSkipped++;
    else snapshotsWritten++;
  }

  if ((index + 1) % 25 === 0 || index + 1 === sources) {
    const elapsed = (performance.now() - started) / 1000;
    process.stdout.write(`\r  seeded ${index + 1}/${sources} sources (${elapsed.toFixed(1)}s)   `);
  }
}
process.stdout.write('\n');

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

const stats = db
  .query('SELECT COUNT(*) AS snapshots, COALESCE(SUM(record_count), 0) AS stored FROM snapshots')
  .get() as { snapshots: number; stored: number };
const dbBytes = fileSize(DB_PATH) + fileSize(`${DB_PATH}-wal`) + fileSize(`${DB_PATH}-shm`);
const rawBytes = dirSize(path.join(dataDir, 'raw'));
const elapsedSec = (performance.now() - started) / 1000;

const manifest = {
  seed,
  sources,
  records,
  versions,
  dataDir,
  createdAt: new Date().toISOString(),
  stats: { snapshots: stats.snapshots, storedRecords: stats.stored, dbBytes, rawBytes },
};
fs.writeFileSync(path.join(dataDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

const fmt = (n: number) => n.toLocaleString('en-US');
console.log('');
console.log('Seed complete');
console.log(`  sources:        ${fmt(sources)}`);
console.log(`  snapshots:      ${fmt(stats.snapshots)} (written ${fmt(snapshotsWritten)}, no-op ${fmt(snapshotsSkipped)})`);
console.log(`  stored records: ${fmt(stats.stored)} (record copies across all snapshots)`);
console.log(`  db size:        ${(dbBytes / 1024 / 1024).toFixed(1)} MiB  (${(dbBytes / Math.max(1, stats.stored)).toFixed(0)} bytes/stored record)`);
console.log(`  raw gzip:       ${(rawBytes / 1024 / 1024).toFixed(1)} MiB`);
console.log(`  elapsed:        ${elapsedSec.toFixed(1)}s`);
console.log(`  manifest:       ${path.join(dataDir, 'manifest.json')}`);
