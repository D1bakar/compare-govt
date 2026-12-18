/**
 * Deterministic synthetic data for the benchmark harness.
 *
 * Pure module: no database or server imports, so it is safe to load before
 * OBS_DATA_DIR is set. Both scripts/bench/seed.ts and scripts/bench/run.ts
 * generate records through here, which guarantees they agree on what the
 * "next version" of a source looks like without shipping payloads around.
 */

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Per-source RNG stream: same (seed, index) always yields the same history. */
export function rngFor(seed: number, index: number): () => number {
  return mulberry32(((seed * 2654435761 + index * 40503) >>> 0) || 1);
}

const CITIES = ['Springfield', 'Riverton', 'Fairview', 'Georgetown', 'Madison', 'Clinton', 'Ashland', 'Burlington'];
const CATEGORIES = ['Permit', 'Inspection', 'License', 'Contract', 'Grant', 'Violation'];
const STATUSES = ['open', 'closed', 'pending', 'review', 'escalated'];
const NOUNS = ['record', 'case', 'file', 'item', 'entry'];

export interface BenchRecord {
  id: string;
  title: string;
  status: string;
  category: string;
  city: string;
  amount: string;
  updated: string;
  description: string;
}

function padId(n: number): string {
  return String(n).padStart(7, '0');
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function randomDate(rng: () => number): string {
  return `2026-${pad2(1 + Math.floor(rng() * 12))}-${pad2(1 + Math.floor(rng() * 28))}`;
}

function makeRecord(seq: number, rng: () => number): BenchRecord {
  const city = CITIES[Math.floor(rng() * CITIES.length)];
  const category = CATEGORIES[Math.floor(rng() * CATEGORIES.length)];
  const noun = NOUNS[Math.floor(rng() * NOUNS.length)];
  const status = STATUSES[Math.floor(rng() * STATUSES.length)];
  return {
    id: `rec-${padId(seq)}`,
    title: `${category} ${noun} in ${city}`,
    status,
    category,
    city,
    amount: String(Math.floor(rng() * 1_000_000) / 100),
    updated: randomDate(rng),
    description: `Synthetic ${noun} ${status} for benchmarking the ${category.toLowerCase()} pipeline in ${city}.`,
  };
}

export function buildBaseRecords(rng: () => number, count: number): BenchRecord[] {
  const out: BenchRecord[] = [];
  for (let i = 1; i <= count; i++) out.push(makeRecord(i, rng));
  return out;
}

/**
 * Deterministic drift between snapshot versions: ~1% modified,
 * ~0.5% added, ~0.5% removed (never removing everything).
 */
export function mutateRecords(records: BenchRecord[], rng: () => number): BenchRecord[] {
  const next = records.map((r) => ({ ...r }));

  const modCount = Math.max(1, Math.floor(next.length * 0.01));
  for (let i = 0; i < modCount && next.length > 0; i++) {
    const rec = next[Math.floor(rng() * next.length)];
    const roll = Math.floor(rng() * 3);
    if (roll === 0) rec.status = STATUSES[Math.floor(rng() * STATUSES.length)];
    else if (roll === 1) rec.amount = String(Number(rec.amount) + Math.floor(rng() * 1000) / 10);
    else rec.updated = randomDate(rng);
  }

  let maxSeq = 0;
  for (const r of next) {
    const n = Number(r.id.slice(4));
    if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
  }
  const addCount = Math.max(1, Math.floor(next.length * 0.005));
  for (let i = 1; i <= addCount; i++) next.push(makeRecord(maxSeq + i, rng));

  const remCount = Math.min(Math.max(1, Math.floor(records.length * 0.005)), Math.max(0, next.length - 10));
  for (let i = 0; i < remCount; i++) {
    next.splice(Math.floor(rng() * next.length), 1);
  }

  return next;
}

/**
 * Build version N of a source's record set. Version 1 is the base set;
 * each later version applies one deterministic mutation round. Seed and
 * run use the same call, so run always knows exactly what seed stored.
 */
export function buildVersion(seed: number, index: number, count: number, version: number): BenchRecord[] {
  const rng = rngFor(seed, index);
  let records = buildBaseRecords(rng, count);
  for (let v = 1; v < version; v++) records = mutateRecords(records, rng);
  return records;
}

export function payloadText(records: BenchRecord[]): string {
  return JSON.stringify(records);
}

export function sourceIdFor(index: number): string {
  return `bench-src-${String(index).padStart(5, '0')}`;
}

export function sourceIndexFor(sourceId: string): number | null {
  const match = /^bench-src-(\d+)$/.exec(sourceId);
  return match ? Number(match[1]) : null;
}

export function makeSource(index: number, seed: number, recordCount: number) {
  const id = sourceIdFor(index);
  const rng = rngFor(seed, index);
  const agency = CITIES[Math.floor(rng() * CITIES.length)];
  return {
    id,
    name: `Bench Source ${String(index).padStart(5, '0')} (${agency})`,
    agency: `${agency} Open Data`,
    jurisdiction: 'US',
    category: CATEGORIES[Math.floor(rng() * CATEGORIES.length)],
    description: 'Synthetic source generated by the benchmark seed script.',
    url: `https://bench.invalid/api/${id}.json`,
    homepage: `https://bench.invalid/${id}`,
    color: '#56636D',
    glyph: 'feed',
    parser: 'generic',
    format: 'json' as const,
    paginationMode: 'none' as const,
    maxRecords: Math.max(recordCount, 500),
    itemsPath: null,
    idField: null,
    titleField: null,
    ignoredFields: [],
    license: 'CC0',
    paused: false,
    intervalMinutes: 60,
    builtin: false,
    status: 'pending' as const,
    lastCheckedAt: null,
    lastChangedAt: null,
    nextCheckAt: null,
    lastError: null,
    lastResult: null,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

// --- tiny CLI helpers (shared by seed.ts and run.ts) ---

export function readNumberArg(name: string, fallback: number): number {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1 || i === process.argv.length - 1) return fallback;
  const value = Number(process.argv[i + 1]);
  return Number.isFinite(value) ? value : fallback;
}

export function readStringArg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1 || i === process.argv.length - 1) return fallback;
  return process.argv[i + 1];
}

export function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}
