import fs from 'node:fs';
import path from 'node:path';

// OBS_DATA_DIR lets tests and benchmarks point at a scratch directory.
export const DATA_DIR = process.env.OBS_DATA_DIR
  ? path.resolve(process.env.OBS_DATA_DIR)
  : path.join(import.meta.dir, '..', '..', 'data');
export const RAW_DIR = path.join(DATA_DIR, 'raw');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(RAW_DIR, { recursive: true });

function safeSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'source';
}

function resolveInsideRaw(relativePath: string): string {
  const candidate = path.resolve(RAW_DIR, relativePath);
  const root = path.resolve(RAW_DIR) + path.sep;
  if (!candidate.startsWith(root)) {
    throw new Error('Invalid raw snapshot storage path.');
  }
  return candidate;
}

export function writeCompressedRawSnapshot(
  sourceId: string,
  version: number,
  rawFormat: string,
  rawText: string,
): { relativePath: string; compressedBytes: number } {
  const safeId = safeSegment(sourceId);
  const ext = rawFormat === 'csv' || rawFormat === 'tsv' ? rawFormat : 'json';
  const dirRel = safeId;
  const fileRel = path.join(dirRel, `v${version}-${crypto.randomUUID().slice(0, 8)}.${ext}.gz`);
  const fullPath = resolveInsideRaw(fileRel);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  const gz = Bun.gzipSync(Buffer.from(rawText, 'utf8'));
  fs.writeFileSync(fullPath, gz);
  return { relativePath: fileRel.replace(/\\/g, '/'), compressedBytes: gz.byteLength };
}

export function readSnapshotRawText(row: { raw_file_path?: string | null; raw_json?: string | null }): string {
  if (row.raw_file_path) {
    try {
      const fullPath = resolveInsideRaw(row.raw_file_path);
      if (fs.existsSync(fullPath)) {
        const compressed = fs.readFileSync(fullPath);
        return Buffer.from(Bun.gunzipSync(compressed)).toString('utf8');
      }
    } catch {
      // Fall back to inline raw_json if file lookup fails
    }
  }
  return row.raw_json ?? '';
}

export function deleteSourceRawFiles(sourceId: string): void {
  const safeId = safeSegment(sourceId);
  const target = resolveInsideRaw(safeId);
  if (fs.existsSync(target)) {
    fs.rmSync(target, { recursive: true, force: true });
  }
}
