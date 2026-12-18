import { afterAll, describe, expect, test } from 'bun:test';

import type { Source } from '../src/shared';
import { ingestPayload } from '../src/server/collector';
import {
  deleteSourceRecord,
  insertAlert,
  insertSource,
  listSourceSummaries,
  listSources,
  summarizeSource,
} from '../src/server/db';

/** The grouped rewrite must be indistinguishable from the per-source queries. */

const created: string[] = [];

function makeSource(id: string): Source {
  return {
    id,
    name: `Summary Test ${id}`,
    agency: 'Test Agency',
    jurisdiction: 'US',
    category: 'Other',
    description: '',
    url: `https://summary-test.invalid/${id}.json`,
    homepage: 'https://summary-test.invalid',
    color: '#56636D',
    glyph: 'feed',
    parser: 'generic',
    format: 'json',
    paginationMode: 'none',
    maxRecords: 500,
    itemsPath: null,
    idField: null,
    titleField: null,
    ignoredFields: [],
    license: '',
    paused: false,
    intervalMinutes: 60,
    builtin: false,
    status: 'pending',
    lastCheckedAt: null,
    lastChangedAt: null,
    nextCheckAt: null,
    lastError: null,
    lastResult: null,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

function payload(records: { id: string; title: string; status: string }[]): string {
  return JSON.stringify(records);
}

afterAll(() => {
  for (const id of created) deleteSourceRecord(id);
});

describe('listSourceSummaries', () => {
  test('matches per-source summarizeSource exactly', () => {
    // Seed two sources with snapshots + changes so every aggregated metric
    // (snapshot counts, latest record count, change counts, 14-day series,
    // 30-day counts, backfill flag, alert counts) has non-trivial data.
    const now = new Date();
    for (const id of ['summary-test-a', 'summary-test-b']) {
      if (!listSources().some((s) => s.id === id)) {
        insertSource(makeSource(id));
        created.push(id);
      }
    }
    const sourceA = listSources().find((s) => s.id === 'summary-test-a')!;
    const sourceB = listSources().find((s) => s.id === 'summary-test-b')!;

    const base = [
      { id: 'r1', title: 'Record one', status: 'open' },
      { id: 'r2', title: 'Record two', status: 'open' },
    ];
    const next = [
      { id: 'r1', title: 'Record one', status: 'closed' },
      { id: 'r3', title: 'Record three', status: 'open' },
    ];
    const t = now.toISOString();
    ingestPayload(sourceA, { rawText: payload(base), capturedAt: t, detectedAt: t, kind: 'capture', note: null });
    ingestPayload(sourceA, { rawText: payload(next), capturedAt: t, detectedAt: t, kind: 'capture', note: null });
    ingestPayload(sourceB, { rawText: payload(base), capturedAt: t, detectedAt: t, kind: 'capture', note: null });
    // Must differ from the baseline or ingestPayload short-circuits on hash.
    const backfill = [...base, { id: 'r9', title: 'Backfilled record', status: 'open' }];
    ingestPayload(sourceB, { rawText: payload(backfill), capturedAt: t, detectedAt: t, kind: 'backfill', note: 'backfill' });

    insertAlert({
      sourceId: sourceA.id,
      channel: 'log',
      target: '',
      enabled: true,
      minSeverity: 'low',
      notifyOnSchema: true,
      ignoreRemovedOnly: false,
      createdAt: t,
    });

    const aggregated = listSourceSummaries(now);
    const perSource = listSources().map((source) => summarizeSource(source, now));
    expect(aggregated).toEqual(perSource);

    // Sanity: the fixture actually exercised the interesting columns.
    const summaryA = aggregated.find((s) => s.id === sourceA.id)!;
    expect(summaryA.snapshotCount).toBeGreaterThanOrEqual(2);
    expect(summaryA.changeCount).toBeGreaterThanOrEqual(1);
    expect(summaryA.alertCount).toBe(1);
    expect(summaryA.changeDays).toHaveLength(14);
    const summaryB = aggregated.find((s) => s.id === sourceB.id)!;
    expect(summaryB.backfilled).toBe(true);
  });
});
