import { describe, expect, test } from 'bun:test';
import { detectSourceFormat, normalizeDataset, parseDelimited, parseRawPayload } from '../src/server/parsers';

describe('parseDelimited & multi-format normalization', () => {
  test('parses RFC 4180 CSV with BOM, quoted commas, escaped quotes, and multiline cells', () => {
    const csv = `\uFEFFid,agency,notes\r\n"1","Dept, Health","Line 1\n""Quoted"" line"\r\n2,Parks,"Simple value"\r\n`;
    const parsed = parseDelimited(csv, ',');
    expect(parsed.headers).toEqual(['id', 'agency', 'notes']);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]).toEqual({
      id: '1',
      agency: 'Dept, Health',
      notes: 'Line 1\n"Quoted" line',
    });
    expect(parsed.rows[1].agency).toBe('Parks');
  });

  test('parses TSV and handles duplicate header names', () => {
    const tsv = 'code\tname\tname\nA1\tAlpha\tBeta\n';
    const parsed = parseDelimited(tsv, '\t');
    expect(parsed.headers).toEqual(['code', 'name', 'name_2']);
    expect(parsed.rows[0]).toEqual({ code: 'A1', name: 'Alpha', name_2: 'Beta' });
  });

  test('detectSourceFormat prioritizes explicit format, content-type, extension, and sniffing', () => {
    expect(detectSourceFormat({ format: 'csv', rawText: '[]' })).toBe('csv');
    expect(detectSourceFormat({ contentType: 'text/csv; charset=utf-8', rawText: 'a,b\n1,2' })).toBe('csv');
    expect(detectSourceFormat({ url: 'https://example.gov/data.tsv', rawText: 'a\tb\n1\t2' })).toBe('tsv');
    expect(detectSourceFormat({ rawText: '  [{"id":1}]' })).toBe('json');
    expect(detectSourceFormat({ rawText: 'id,amount\n1,42' })).toBe('csv');
  });

  test('normalizes CKAN result.records, strips ignoredFields, and respects maxRecords > 80', () => {
    const records = Array.from({ length: 150 }, (_, i) => ({
      _id: i + 1,
      title: `Item ${i + 1}`,
      amount: String((i + 1) * 10),
      fetched_at: '2026-12-18T00:00:00Z',
    }));
    const raw = { success: true, result: { records } };
    const normalized = normalizeDataset('generic', raw, {
      parser: 'generic',
      idField: '_id',
      titleField: 'title',
      ignoredFields: ['fetched_at'],
      maxRecords: 200,
    });

    expect(normalized.records).toHaveLength(150);
    expect(normalized.columns).toEqual(['_id', 'title', 'amount']);
    expect(normalized.records[0].fields.fetched_at).toBeUndefined();
    expect(normalized.records[149].id).toBe('150');
  });

  test('parseRawPayload parses CSV into row array and preserves headers', () => {
    const parsed = parseRawPayload('id,status\n10,open\n11,closed\n', 'csv');
    expect(parsed.rawFormat).toBe('csv');
    expect(parsed.headers).toEqual(['id', 'status']);
    expect(Array.isArray(parsed.raw)).toBe(true);
  });
});
