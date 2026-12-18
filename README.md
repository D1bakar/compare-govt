# CivicData Observatory

CivicData Observatory monitors public government and open-data feeds, archives immutable historical snapshots, detects record-level and schema-level changes, and shows side-by-side diffs in a web UI.

## Stack

- **Runtime & HTTP server:** Bun (`src/server.ts`)
- **Database & storage:** SQLite (`bun:sqlite` WAL mode in `data/observatory.db`) + gzip-compressed raw snapshots (`data/raw/`)
- **Frontend:** React 19 + TypeScript bundled with `Bun.build` (`scripts/build.ts`)
- **Built-in live sources:** USGS Earthquakes, Federal Register Proposed Rules, openFDA Food Enforcement Reports, NYC 311 Service Requests, and UK Parliament Open Petitions (`src/server/catalog.ts`)

## Key Features

- **Multi-format ingestion:** JSON, CSV, and TSV parsing with format auto-detection (`src/server/parsers.ts`), plus Socrata (`$limit`/`$offset`), CKAN (`limit`/`offset`), and generic offset pagination.
- **Provenance & integrity:** Separate SHA-256 checksums for normalized records and raw responses, HTTP status / `ETag` / `Last-Modified` metadata, `304 Not Modified` conditional checks, license tracking, and downloadable JSON provenance manifests (`/api/snapshots/:id/manifest`).
- **Row & schema diffing:** Key-aligned added, modified, and removed row tracking (`src/server/diff.ts`), token-level text diffs (`wordDiff`), schema evolution detection (added/removed columns), per-source ignored fields, and CSV/JSON diff exports (`/api/compare/export`).
- **Watch alerts & safety:** Configurable alert rules (`log` inbox or `webhook` HTTP POST) with severity filters, rolling-window removal suppression, SSRF/private-IP blocking (`src/server/security.ts`), and custom-source `robots.txt` enforcement.
- **Search & archive:** Server-side paginated source record browsing (`/api/sources/:id/records`) and cross-snapshot historical record search (`/api/search`).

## Commands

```bash
bun install
bun run build       # Bundle client assets into dist/
bun run start       # Start server on http://127.0.0.1:8787 (or PORT env var)
bun run typecheck   # Run TypeScript check
bun test            # Run automated unit and API tests
bun run bench:seed  # Seed a synthetic scratch DB (bench/scratch, gitignored)
bun run bench       # Run the performance benchmark against it (see docs/benchmarks.md)
```

## REST API Overview

- `GET /api/health` — Server health check
- `GET /api/overview` — Global stats, 14-day activity, and recent changes
- `GET /api/sources`, `POST /api/sources`, `GET/PATCH/DELETE /api/sources/:id` — Source lifecycle
- `POST /api/sources/:id/check`, `POST /api/sources/check-all` — Manual sweeps
- `GET /api/sources/:id/records?q=&page=&limit=` — Paginated latest snapshot records
- `GET /api/snapshots`, `GET /api/snapshots/:id`, `GET /api/snapshots/:id/download`, `GET /api/snapshots/:id/manifest` — Archive & provenance
- `GET /api/compare?from=&to=`, `GET /api/compare/export?from=&to=&format=csv|json&type=all|added|modified|removed` — Version comparison & diff export
- `GET /api/search?q=&source=&limit=` — Global search across archived snapshots
- `GET/POST /api/alerts`, `PATCH/DELETE /api/alerts/:id`, `POST /api/alerts/:id/test`, `GET /api/alerts/deliveries` — Watch rules & delivery logs
