import { useMemo } from 'react';
import { Columns3, Minus, Pencil, Plus } from 'lucide-react';
import type { DiffItem, FieldDiff, SchemaChange } from '../../shared';
import { fieldLabel, prettyValue, typeLabel } from '../lib';

export function SchemaChangesBanner({ schemaChanges }: { schemaChanges?: SchemaChange }) {
  if (!schemaChanges) return null;
  const added = schemaChanges.addedColumns ?? [];
  const removed = schemaChanges.removedColumns ?? [];
  if (added.length === 0 && removed.length === 0) return null;

  return (
    <div className="schema-banner" role="region" aria-label="Schema changes">
      <div className="schema-banner-head">
        <Columns3 size={15} aria-hidden="true" />
        <strong>Schema changes detected</strong>
      </div>
      <div className="schema-chips">
        {added.map((col) => (
          <span key={`add-${col}`} className="schema-chip schema-chip-add">
            + {fieldLabel(col)} <code>{col}</code>
          </span>
        ))}
        {removed.map((col) => (
          <span key={`rem-${col}`} className="schema-chip schema-chip-rem">
            − {fieldLabel(col)} <code>{col}</code>
          </span>
        ))}
      </div>
    </div>
  );
}

export interface DiffSegment {
  type: 'same' | 'del' | 'ins';
  text: string;
}

function tokenize(text: string): string[] {
  return text.split(/(\s+|[.,;:!?()[\]{}"“”'\/\-–—])/g).filter((token) => token.length > 0);
}

function mergeSegments(segments: DiffSegment[]): DiffSegment[] {
  const merged: DiffSegment[] = [];
  for (const segment of segments) {
    const last = merged[merged.length - 1];
    if (last && last.type === segment.type) last.text += segment.text;
    else merged.push({ ...segment });
  }
  return merged;
}

/** Word-level (token) diff with a longest-common-subsequence table. */
export function wordDiff(before: string, after: string): { before: DiffSegment[]; after: DiffSegment[] } {
  if (before === after) {
    return { before: [{ type: 'same', text: before }], after: [{ type: 'same', text: after }] };
  }
  const a = tokenize(before);
  const b = tokenize(after);
  if (a.length === 0 || b.length === 0 || a.length * b.length > 220_000) {
    return {
      before: before ? [{ type: 'del', text: before }] : [],
      after: after ? [{ type: 'ins', text: after }] : [],
    };
  }
  const n = b.length;
  const width = n + 1;
  const dp = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i * width + j] =
        a[i] === b[j]
          ? dp[(i + 1) * width + j + 1] + 1
          : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1]);
    }
  }
  const beforeSegs: DiffSegment[] = [];
  const afterSegs: DiffSegment[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < n) {
    if (a[i] === b[j]) {
      beforeSegs.push({ type: 'same', text: a[i] });
      afterSegs.push({ type: 'same', text: b[j] });
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
      beforeSegs.push({ type: 'del', text: a[i] });
      i += 1;
    } else {
      afterSegs.push({ type: 'ins', text: b[j] });
      j += 1;
    }
  }
  while (i < a.length) beforeSegs.push({ type: 'del', text: a[i++] });
  while (j < b.length) afterSegs.push({ type: 'ins', text: b[j++] });
  return { before: mergeSegments(beforeSegs), after: mergeSegments(afterSegs) };
}

function Segments({ segments, side }: { segments: DiffSegment[]; side: 'before' | 'after' }) {
  return (
    <>
      {segments.map((segment, index) => {
        const marked = (side === 'before' && segment.type === 'del') || (side === 'after' && segment.type === 'ins');
        return marked ? (
          <mark key={index} className={side === 'before' ? 'wd-del' : 'wd-ins'}>
            {segment.text}
          </mark>
        ) : (
          <span key={index}>{segment.text}</span>
        );
      })}
    </>
  );
}

function ModifiedRow({ diff }: { diff: FieldDiff }) {
  const beforeText = diff.before === null ? null : prettyValue(diff.before);
  const afterText = diff.after === null ? null : prettyValue(diff.after);
  const segments = useMemo(
    () => wordDiff(beforeText ?? '', afterText ?? ''),
    [beforeText, afterText],
  );
  return (
    <div className="diff-tr">
      <div className="diff-field">
        <code>{fieldLabel(diff.field)}</code>
      </div>
      <div className="diff-cell diff-before">
        <span className="mobile-label">Before</span>
        {beforeText === null ? (
          <span className="diff-empty">Field was not present</span>
        ) : (
          <div className="diff-text">
            <Segments segments={segments.before} side="before" />
          </div>
        )}
      </div>
      <div className="diff-cell diff-after">
        <span className="mobile-label">After</span>
        {afterText === null ? (
          <span className="diff-empty">Field was removed</span>
        ) : (
          <div className="diff-text">
            <Segments segments={segments.after} side="after" />
          </div>
        )}
      </div>
    </div>
  );
}

interface DiffItemCardProps {
  item: DiffItem;
  compact?: boolean;
}

export function DiffItemCard({ item, compact = false }: DiffItemCardProps) {
  const Icon = item.type === 'added' ? Plus : item.type === 'modified' ? Pencil : Minus;
  const allFields = item.fields.filter(
    (field) => !(field.field === 'title' && (field.after === item.title || field.before === item.title)),
  );
  const fields = compact ? allFields.slice(0, 3) : allFields;
  const hiddenFields = allFields.length - fields.length;

  return (
    <article className={`diff-card diff-card-${item.type} ${compact ? 'is-compact' : ''}`}>
      <header className="diff-card-head">
        <span className="diff-mark" aria-hidden="true">
          <Icon size={16} strokeWidth={2.4} />
        </span>
        <div className="diff-title-block">
          <h3>{item.title}</h3>
          <div className="diff-meta">
            <span className={`diff-kind kind-${item.type}`}>{typeLabel(item.type)}</span>
            <code className="id-chip" title={`Record id: ${item.id}`}>
              {item.id}
            </code>
          </div>
        </div>
      </header>

      {fields.length > 0 && item.type === 'modified' && (
        <div className="diff-table diff-table-modified">
          <div className="diff-tr diff-th" aria-hidden="true">
            <span>Field</span>
            <span>Before</span>
            <span>After</span>
          </div>
          {fields.map((field) => (
            <ModifiedRow key={field.field} diff={field} />
          ))}
        </div>
      )}

      {fields.length > 0 && item.type !== 'modified' && (
        <div className="diff-table diff-table-simple">
          <div className="diff-tr diff-th" aria-hidden="true">
            <span>Field</span>
            <span>{item.type === 'added' ? 'Value in the new copy' : 'Value in the earlier copy'}</span>
          </div>
          {fields.map((field) => {
            const value = item.type === 'added' ? field.after : field.before;
            const isLink = /(^|_)url$/i.test(field.field) && /^https?:\/\//i.test(value ?? '');
            return (
              <div className="diff-tr" key={field.field}>
                <div className="diff-field">
                  <code>{fieldLabel(field.field)}</code>
                </div>
                <div className="diff-cell diff-single">
                  <span className="mobile-label">{item.type === 'added' ? 'New value' : 'Earlier value'}</span>
                  {isLink ? (
                    <a className="diff-text diff-link" href={value ?? ''} target="_blank" rel="noreferrer">
                      {value}
                    </a>
                  ) : (
                    <div className="diff-text">{prettyValue(value)}</div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {fields.length === 0 && (
        <p className="diff-no-fields">This record changed, but only in fields that are not shown here.</p>
      )}

      {compact && hiddenFields > 0 && (
        <p className="diff-more">
          +{hiddenFields} more field{hiddenFields === 1 ? '' : 's'} in the full comparison
        </p>
      )}
    </article>
  );
}
