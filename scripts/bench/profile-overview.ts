/**
 * Micro-profile of /api/overview to find where the time goes.
 * Usage: bun run scripts/bench/profile-overview.ts
 */
import path from 'node:path';

process.env.OBS_DATA_DIR = path.resolve(process.argv[2] ?? path.join('bench', 'scratch'));

const { dayKeys, db, listChanges, listSourceSummaries } = await import('../../src/server/db');
const { buildOverview } = await import('../../src/server/collector');

function time(label: string, fn: () => unknown, iters = 10): number {
  fn(); // warmup
  const t0 = performance.now();
  for (let i = 0; i < iters; i++) fn();
  const per = (performance.now() - t0) / iters;
  console.log(`  ${label.padEnd(52)} ${per.toFixed(1)}ms`);
  return per;
}

console.log('Overview breakdown (per call):');
time('listSourceSummaries (all grouped queries)', () => listSourceSummaries());

const now = new Date();
const keys = dayKeys(14, now);
const since = `${keys[0]}T00:00:00.000Z`;
time('activity GROUP BY day', () =>
  db
    .query(
      `SELECT substr(detected_at, 1, 10) AS day, SUM(added) AS added, SUM(modified) AS modified, SUM(removed) AS removed
       FROM changes WHERE detected_at >= ? GROUP BY day`,
    )
    .all(since),
);
const weekAgo = new Date(now.getTime() - 7 * 86400000).toISOString();
const dayAgo = new Date(now.getTime() - 86400000).toISOString();
time('COUNT changes (all / 7d / 24h)', () => {
  db.query('SELECT COUNT(*) AS n FROM changes').get();
  db.query('SELECT COUNT(*) AS n FROM changes WHERE detected_at >= ?').get(weekAgo);
  db.query('SELECT COUNT(*) AS n FROM changes WHERE detected_at >= ?').get(dayAgo);
});
time('snapshots COUNT + SUM(raw_bytes)', () =>
  db.query('SELECT COUNT(*) AS n, COALESCE(SUM(raw_bytes), 0) AS bytes FROM snapshots').get(),
);
time('listChanges({limit:5})', () => listChanges({ limit: 5 }));

let overview!: ReturnType<typeof buildOverview>;
time('buildOverview (total)', () => {
  overview = buildOverview();
});
time('JSON.stringify(overview)', () => JSON.stringify(overview));
console.log(
  `  overview payload: ${((JSON.stringify(overview).length / 1024) | 0).toLocaleString()} KiB, ` +
    `sources: ${overview.sources.length}`,
);
