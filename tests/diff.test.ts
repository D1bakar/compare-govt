import { describe, expect, test } from 'bun:test';
import type { CompareResult, NormalizedRecord } from '../src/shared';
import { diffRecords, exportCompareAsCsv, recordsHash } from '../src/server/diff';

describe('diffRecords, schema evolution & CSV diff export', () => {
  const v1: NormalizedRecord[] = [
    { id: '1', title: 'Line A', fields: { department: 'Health', budget: '1000', legacy_code: 'H1' } },
    { id: '2', title: 'Line B', fields: { department: 'Transit', budget: '2500', legacy_code: 'T2' } },
  ];

  const v2: NormalizedRecord[] = [
    { id: '1', title: 'Line A', fields: { department: 'Health', budget: '1250', program: 'Clinic' } },
    { id: '3', title: 'Line C', fields: { department: 'Parks', budget: '800', program: 'Trails' } },
  ];

  test('detects added, modified, removed records and schema column changes', () => {
    const diff = diffRecords(v1, v2, {
      beforeColumns: ['department', 'budget', 'legacy_code'],
      afterColumns: ['department', 'budget', 'program'],
    });

    expect(diff.added).toBe(1);
    expect(diff.modified).toBe(1);
    expect(diff.removed).toBe(1);
    expect(diff.total).toBe(3);
    expect(diff.severity).toBe('high');
    expect(diff.schemaChanges).toEqual({
      addedColumns: ['program'],
      removedColumns: ['legacy_code'],
    });
  });

  test('detects pure schema evolution when row values stay identical', () => {
    const diff = diffRecords(v1, v1, {
      beforeColumns: ['department', 'budget', 'legacy_code'],
      afterColumns: ['department', 'budget', 'legacy_code', 'audit_flag'],
    });
    expect(diff.total).toBe(0);
    expect(diff.schemaChanges.addedColumns).toEqual(['audit_flag']);
    expect(diff.headline).toContain('1 column added');
  });

  test('recordsHash is deterministic regardless of array order', () => {
    expect(recordsHash([v1[0], v1[1]])).toBe(recordsHash([v1[1], v1[0]]));
  });

  test('exportCompareAsCsv formats CSV rows and neutralizes spreadsheet formula prefixes', () => {
    const unsafeAfter: NormalizedRecord[] = [
      { id: '1', title: '=HYPERLINK("bad")', fields: { budget: '+1250' } },
    ];
    const diff = diffRecords(
      [{ id: '1', title: 'Line A', fields: { budget: '1000' } }],
      unsafeAfter,
      { beforeColumns: ['budget'], afterColumns: ['budget', 'new_col'] },
    );

    const compareMock = {
      schemaChanges: diff.schemaChanges,
      items: diff.items,
    } as unknown as CompareResult;

    const csv = exportCompareAsCsv(compareMock, 'all');
    expect(csv).toContain('schema_column_added,,,new_col,,present');
    expect(csv).toContain(`'=HYPERLINK(""bad"")`);
    expect(csv).toContain(`'+1250`);
  });
});
