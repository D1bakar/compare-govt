import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import type { Source } from '../src/shared';
import { handleApi } from '../src/server';
import { createAlertRule, deliverAlert } from '../src/server/alerts';
import { ingestPayload } from '../src/server/collector';
import { deleteSourceRecord, getSnapshotRow, insertSource, searchHistoricalRecords } from '../src/server/db';
import { RAW_DIR, readSnapshotRawText } from '../src/server/storage';

const TEST_SOURCE_ID = `test-civic-${crypto.randomUUID().slice(0, 8)}`;

afterAll(() => {
  deleteSourceRecord(TEST_SOURCE_ID);
});

describe('End-to-end CSV ingestion, gzip storage, API routes, search & alerts', () => {
  test('ingests two CSV versions, compresses raw files, exports diff, searches archive, and logs alerts', async () => {
    const now = new Date().toISOString();
    const source: Source = {
      id: TEST_SOURCE_ID,
      name: 'Test Municipal Budget CSV',
      agency: 'Test City Finance',
      jurisdiction: 'Test City',
      category: 'Economy',
      description: 'Integration test CSV dataset',
      url: 'https://example.gov/budget.csv',
      homepage: 'https://example.gov',
      color: '#3A6B4C',
      glyph: 'chart',
      parser: 'generic',
      format: 'csv',
      paginationMode: 'none',
      maxRecords: 500,
      itemsPath: null,
      idField: 'line_id',
      titleField: 'program',
      ignoredFields: ['synced_at'],
      license: 'CC0-1.0',
      paused: false,
      intervalMinutes: 60,
      builtin: false,
      status: 'live',
      lastCheckedAt: now,
      lastChangedAt: null,
      nextCheckAt: now,
      lastError: null,
      lastResult: 'new',
      createdAt: now,
    };

    insertSource(source);

    const csv1 = 'line_id,program,amount,synced_at\nB1,Street Repair,100000,2026-12-01\nB2,Library Books,50000,2026-12-01\n';
    const r1 = ingestPayload(source, {
      rawText: csv1,
      capturedAt: '2026-12-01T00:00:00Z',
      detectedAt: '2026-12-01T00:00:00Z',
      kind: 'capture',
      note: null,
      httpStatus: 200,
      etag: '"v1"',
      contentType: 'text/csv',
    });
    expect(r1.status).toBe('baseline');

    // Identical except ignored field synced_at -> must NOT create a new version.
    const csvSame = 'line_id,program,amount,synced_at\nB1,Street Repair,100000,2026-12-02\nB2,Library Books,50000,2026-12-02\n';
    const rSame = ingestPayload(source, {
      rawText: csvSame,
      capturedAt: '2026-12-02T00:00:00Z',
      detectedAt: '2026-12-02T00:00:00Z',
      kind: 'capture',
      note: null,
    });
    expect(rSame.status).toBe('same');

    // Version 2: modify B1, add B3, add column funding_source.
    const csv2 =
      'line_id,program,amount,funding_source,synced_at\nB1,Street Repair,125000,General,2026-12-03\nB2,Library Books,50000,General,2026-12-03\nB3,Bike Lanes,75000,Grant,2026-12-03\n';
    const r2 = ingestPayload(source, {
      rawText: csv2,
      capturedAt: '2026-12-03T00:00:00Z',
      detectedAt: '2026-12-03T00:00:00Z',
      kind: 'capture',
      note: null,
      httpStatus: 200,
      contentType: 'text/csv',
    });
    expect(r2.status).toBe('changed');
    expect(r2.added).toBe(1);
    expect(r2.modified).toBe(2); // B1 updated amount + funding_source; B2 gained funding_source
    expect(r2.changeId).toBeDefined();

    // Verify gzip storage on disk and inline raw_json stays empty.
    const snap2Row = getSnapshotRow(r2.snapshotId);
    expect(snap2Row).not.toBeNull();
    expect(snap2Row!.raw_json).toBe('');
    expect(snap2Row!.raw_file_path).toBeTruthy();
    expect(fs.existsSync(path.join(RAW_DIR, snap2Row!.raw_file_path!))).toBe(true);
    expect(readSnapshotRawText(snap2Row!)).toBe(csv2);

    // Verify paginated records API
    const recRes = await handleApi(
      new Request(`http://127.0.0.1/api/sources/${TEST_SOURCE_ID}/records?q=Bike&page=1&limit=10`),
      new URL(`http://127.0.0.1/api/sources/${TEST_SOURCE_ID}/records?q=Bike&page=1&limit=10`),
    );
    expect(recRes.status).toBe(200);
    const recJson = (await recRes.json()) as any;
    expect(recJson.total).toBe(3);
    expect(recJson.filtered).toBe(1);
    expect(recJson.records[0].id).toBe('B3');

    // Verify compare export CSV + schema change
    const expRes = await handleApi(
      new Request(`http://127.0.0.1/api/compare/export?from=${r1.snapshotId}&to=${r2.snapshotId}&format=csv`),
      new URL(`http://127.0.0.1/api/compare/export?from=${r1.snapshotId}&to=${r2.snapshotId}&format=csv`),
    );
    expect(expRes.status).toBe(200);
    const expCsv = await expRes.text();
    expect(expCsv).toContain('schema_column_added,,,funding_source,,present');
    expect(expCsv).toContain('Street Repair');

    // Verify manifest endpoint
    const manRes = await handleApi(
      new Request(`http://127.0.0.1/api/snapshots/${r2.snapshotId}/manifest`),
      new URL(`http://127.0.0.1/api/snapshots/${r2.snapshotId}/manifest`),
    );
    expect(manRes.status).toBe(200);
    const manJson = (await manRes.json()) as any;
    expect(manJson.source.license).toBe('CC0-1.0');
    expect(manJson.fetch.rawFormat).toBe('csv');
    expect(manJson.normalized.columns).toContain('funding_source');

    // Verify historical search across snapshots
    const hits = searchHistoricalRecords('Bike Lanes', { sourceId: TEST_SOURCE_ID });
    expect(hits.length).toBe(1);
    expect(hits[0].version).toBe(2);

    // Verify alert creation and local inbox delivery
    const rule = await createAlertRule({ sourceId: TEST_SOURCE_ID, channel: 'log', minSeverity: 'low' });
    const delivery = await deliverAlert(rule, source, null, { isTest: true });
    expect(delivery.status).toBe('sent');
  });
});
