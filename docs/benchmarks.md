# Benchmarks

Reproducible performance measurements for CivicData Observatory. Every section
below was produced by the harness in `scripts/bench/` — regenerate with:

```bash
bun run bench:seed -- --sources 1000 --records 500 --snapshots 3   # synthetic fixture (~2 min)
bun run bench -- --iters 30 --sweep-sources 1000 --write           # measure + append here
```

The fixture is deterministic (seeded RNG) and writes to `bench/scratch/`
(gitignored) via `OBS_DATA_DIR`, so it never touches the real `data/` database.

## Baseline findings (Phase 0, 1,000 sources × 500 records × 3 snapshots)

- **A single sweep freezes the whole API for ~26 s** — `sweepDue` runs an
  unbounded `Promise.all` of synchronous ingest work, so max event-loop lag
  ≈ sweep wall time. Even the hash-matched no-op path stalls 10 s.
- **`/api/search` p95 = 4.2 s** — it parses up to 250 snapshot `records_json`
  blobs and substring-scans them in JS.
- **`/api/overview` p95 = 1.2 s** — ~7 queries per source (N+1) across 1,000 sources.
- **Storage = 349 bytes per stored record** (325 SQLite + 24 raw gzip);
  1.5 M record copies ≈ 499 MiB on disk.
- Ingest throughput ≈ **38 sources/sec** for the changed path.



Parameters: `1000` sources × `500` records × `3` snapshots, `--iters 30`, `--sweep-sources 1000`.

| Metric | Value | Detail |
| --- | ---: | --- |
| sources seeded | 1000 | manifest: 1000 |
| snapshots stored | 3,000 |  |
| record copies stored | 1,500,000 |  |
| sqlite bytes/record | 325 | 465.6 MiB total |
| raw gzip bytes/record | 24 | 33.6 MiB total |
| total on-disk bytes/record | 349 | 499.3 MiB |
| sweep wall (all changed) | 26255ms | 1000 changed, max event-loop lag 26267ms |
| sweep wall (all no-op) | 10414ms | 1000 hash-matched, max lag 10440ms |
| event-loop stall during sweep | 26267ms | mean 13132ms — API is frozen this long |
| sources/sec (changed) | 38.1 |  |
| api /api/sources | 243ms | p50 116ms · mean 131ms · n=30 |
| api /api/overview | 1169ms | p50 881ms · mean 1041ms · n=30 |
| api /api/search | 4222ms | p50 2468ms · mean 2839ms · n=30 |
| api /api/compare | 280ms | p50 182ms · mean 195ms · n=30 |
| api /api/…/records | 1.1ms | p50 683µs · mean 738µs · n=30 |


## Phase 1 run — 2026-12-18 14:17 UTC (sweep pool + grouped summaries + light overview refs)

Parameters: `1000` sources × `500` records × `3` snapshots, `--iters 30`, `--sweep-sources 1000`.
Dataset had grown from earlier comparison runs: 5,000 snapshots / 2.5M record copies
(baseline above: 3,000 / 1.5M), so API rows here face ~67 % more data.

| Metric | Value | Detail |
| --- | ---: | --- |
| sources seeded | 1000 | manifest: 1000 |
| snapshots stored | 5,000 |  |
| record copies stored | 2,500,000 |  |
| sqlite bytes/record | 327 | 778.7 MiB total |
| raw gzip bytes/record | 24 | 56.1 MiB total |
| total on-disk bytes/record | 350 | 834.8 MiB |
| sweep wall (changed, legacy) | 40306ms | 1000 changed, max event-loop lag 40329ms |
| sweep wall (changed, pooled) | 35093ms | 1000 changed, max lag 1389ms · 16 slots, 1/host |
| sweep wall (no-op, legacy) | 9835ms | 1000 hash-matched, max lag 9958ms |
| event-loop stall (legacy sweep) | 40329ms | mean 40329ms — API is frozen this long |
| event-loop stall (pooled sweep) | 1389ms | mean 524ms — worst single-source hiccup |
| sources/sec (pooled, changed) | 28.5 |  |
| api /api/sources | 267ms | p50 128ms · mean 147ms · n=30 |
| api /api/overview | 1902ms | p50 1558ms · mean 1655ms · n=30 — measured BEFORE the idx_snapshots_raw_bytes fix; see profile below |
| api /api/search | 5376ms | p50 4006ms · mean 4124ms · n=30 |
| api /api/compare | 2014ms | p50 774ms · mean 947ms · n=30 |
| api /api/…/records | 2.3ms | p50 795µs · mean 1.1ms · n=30 |


## Benchmark run — 2026-12-18 14:30 UTC

Parameters: `1000` sources × `500` records × `3` snapshots, `--iters 30`, `--sweep-sources 1000`.

| Metric | Value | Detail |
| --- | ---: | --- |
| sources seeded | 1000 | manifest: 1000 |
| snapshots stored | 7,000 |  |
| record copies stored | 3,500,000 |  |
| sqlite bytes/record | 327 | 1.07 GiB total |
| raw gzip bytes/record | 24 | 78.5 MiB total |
| total on-disk bytes/record | 351 | 1.14 GiB |
| api /api/sources | 233ms | p50 119ms · mean 130ms · n=30 |
| api /api/overview | 345ms | p50 171ms · mean 192ms · n=30 |
| api /api/search | 6709ms | p50 3487ms · mean 3858ms · n=30 |
| api /api/compare | 2640ms | p50 714ms · mean 1172ms · n=30 |
| api /api/…/records | 9.6ms | p50 1.1ms · mean 3.1ms · n=30 |

## Phase 1 findings (vs Phase 0 baseline)

| Metric | Phase 0 baseline | Phase 1 | Change |
| --- | ---: | ---: | --- |
| Worst API freeze during sweep | 26,267ms | **1,389ms** (pooled) | ~19× shorter |
| Mean stall during sweep | 13,132ms | **524ms** | ~25× shorter |
| Sweep wall (1,000 changed) | 26,255ms | 35,093ms pooled · 40,306ms legacy | pooled also 13% faster than legacy |
| `/api/sources` p95 | 243ms | 233ms | flat on 2.3× more snapshots |
| `/api/overview` p95 | 1,169ms | **345ms** | 3.4× faster (grouped queries + light refs + covering index) |
| `/api/search` p95 | 4,222ms | 6,709ms | still blob-bound → Phase 2 |
| `/api/compare` p95 | 280ms | 2,640ms | reads full snapshot blobs; dataset grew 2.3× → Phase 2 |

Caveats: Phase 1 runs faced a larger dataset (7,000 snapshots / 3.5M record copies
at 14:30 vs 3,000 / 1.5M at baseline) and routes are measured sequentially, so
blob-reading endpoints (`search`, `compare`) are not directly comparable — they
are Phase 2 targets by design. Sweep numbers come from the 14:17 run (5,000
snapshots).

### Overflow-page finding (why overview was slow even after the N+1 fix)

`SELECT COUNT(*), SUM(raw_bytes) FROM snapshots` took **1,911.9ms** on 5,000
rows: `raw_bytes` is serialized *after* `records_json` (~150KB/row) in the SQLite
row format, so it lives in overflow pages — the scan had to read **every stored
blob** to sum one small integer. Columns *before* `records_json` (`kind`,
`record_count`) stay on leaf pages, which is why sibling queries were fast.

Fix: `idx_snapshots_raw_bytes` (covering index) answers the aggregate from index
pages alone: **1,911.9ms → 0.3ms**; `buildOverview` **1,925ms → 236ms**
(micro-profile: `bun run scripts/bench/profile-overview.ts`); endpoint p95
1,902ms → 345ms.

Rule of thumb for this schema: any aggregate or filter touching columns *after*
`records_json` reads the whole table's blobs. Phase 2 (normalized `records`
table, blobs out of rows) removes this class of problem entirely.

