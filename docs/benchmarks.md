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

