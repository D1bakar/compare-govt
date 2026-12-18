import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, ExternalLink, FileCheck2, FileText, Search, X } from 'lucide-react';
import type { SnapshotDetail } from '../../shared';
import { api, fieldLabel, formatBytes, formatDateTime, formatNumber, prettyValue, shortHash } from '../lib';
import { SourceGlyph } from './SourceGlyph';

interface SnapshotDrawerProps {
  snapshotId: number;
  onClose: () => void;
}

export function SnapshotDrawer({ snapshotId, onClose }: SnapshotDrawerProps) {
  const [detail, setDetail] = useState<SnapshotDetail | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'records' | 'raw'>('records');
  const [query, setQuery] = useState('');
  const [visible, setVisible] = useState(8);
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    let alive = true;
    setDetail(null);
    setError('');
    setTab('records');
    setQuery('');
    setVisible(8);
    api<SnapshotDetail>(`/api/snapshots/${snapshotId}`)
      .then((data) => {
        if (alive) setDetail(data);
      })
      .catch((err: Error) => {
        if (alive) setError(err.message);
      });
    return () => {
      alive = false;
    };
  }, [snapshotId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCloseRef.current();
    };
    document.addEventListener('keydown', onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  const filteredRecords = useMemo(() => {
    if (!detail) return [];
    const q = query.trim().toLowerCase();
    if (!q) return detail.records;
    return detail.records.filter((record) => {
      if (record.title.toLowerCase().includes(q) || record.id.toLowerCase().includes(q)) return true;
      return Object.values(record.fields).some((value) => value.toLowerCase().includes(q));
    });
  }, [detail, query]);

  const rawPretty = useMemo(() => {
    if (!detail) return '';
    if (detail.rawFormat === 'json' && !detail.rawTruncated) {
      try {
        return JSON.stringify(JSON.parse(detail.rawText), null, 2);
      } catch {
        return detail.rawText;
      }
    }
    return detail.rawText;
  }, [detail]);

  const shownRecords = filteredRecords.slice(0, visible);
  const formatUpper = (detail?.rawFormat || 'json').toUpperCase();

  return createPortal(
    <div
      className="overlay"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <aside className="drawer" role="dialog" aria-modal="true" aria-labelledby="snapshot-drawer-title">
        <header className="drawer-head">
          <div className="drawer-head-text">
            <p className="drawer-kicker">
              Saved copy {detail ? `· v${detail.version} · ${formatUpper}` : ''}
            </p>
            <h2 id="snapshot-drawer-title">
              {detail ? (
                <>
                  <SourceGlyph glyph={detail.source.glyph} color={detail.source.color} size="sm" />
                  {detail.source.name}
                </>
              ) : (
                'Loading copy'
              )}
            </h2>
          </div>
          <button ref={closeRef} type="button" className="icon-btn" onClick={onClose} aria-label="Close saved copy">
            <X size={19} />
          </button>
        </header>

        <div className="drawer-body">
          {!detail && !error && (
            <div className="drawer-loading" aria-live="polite">
              <span className="spinner" aria-hidden="true" />
              Reading the saved copy…
            </div>
          )}
          {error && (
            <div className="inline-error" role="alert">
              <strong>Could not open this copy.</strong>
              <p>{error}</p>
            </div>
          )}

          {detail && (
            <>
              <div className="drawer-meta">
                <div>
                  <span>Captured</span>
                  <b>{formatDateTime(detail.capturedAt)}</b>
                </div>
                <div>
                  <span>Records</span>
                  <b>{formatNumber(detail.recordCount)}</b>
                </div>
                <div>
                  <span>Method &amp; HTTP</span>
                  <b>
                    {detail.kind === 'backfill' ? 'Backfilled' : 'Live capture'}
                    {detail.httpStatus ? ` · HTTP ${detail.httpStatus}` : ''}
                  </b>
                </div>
                <div>
                  <span>Response size</span>
                  <b>{formatBytes(detail.rawBytes)} ({formatUpper})</b>
                </div>
                {detail.source.license && (
                  <div>
                    <span>License</span>
                    <b>{detail.source.license}</b>
                  </div>
                )}
                {detail.etag && (
                  <div>
                    <span>HTTP ETag</span>
                    <b><code>{detail.etag}</code></b>
                  </div>
                )}
              </div>

              {detail.note && <p className="drawer-note">{detail.note}</p>}

              <div className="drawer-checksum">
                <span>Normalized SHA-256</span>
                <code title={detail.contentHash}>{shortHash(detail.contentHash)}</code>
                {detail.rawHash && (
                  <>
                    <span>Raw file SHA-256</span>
                    <code title={detail.rawHash}>{shortHash(detail.rawHash)}</code>
                  </>
                )}
              </div>

              {detail.prevSnapshotId && (
                <p className="drawer-hint">
                  This copy has a stored comparison with v{detail.version - 1}. Close this panel and choose “Compare” to see every field that changed.
                </p>
              )}

              <div className="drawer-tools">
                <div className="segmented segmented-sm" role="tablist" aria-label="Copy contents">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'records'}
                    className={tab === 'records' ? 'is-active' : ''}
                    onClick={() => setTab('records')}
                  >
                    Records
                    <span>{detail.records.length}</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'raw'}
                    className={tab === 'raw' ? 'is-active' : ''}
                    onClick={() => setTab('raw')}
                  >
                    Raw response
                  </button>
                </div>
                <div className="drawer-download-group">
                  <a className="btn btn-dark btn-sm" href={`/api/snapshots/${detail.id}/download`}>
                    <Download size={14} /> Download {formatUpper}
                  </a>
                  <a className="btn btn-ghost btn-sm" href={`/api/snapshots/${detail.id}/manifest?download=1`}>
                    <FileCheck2 size={14} /> Manifest
                  </a>
                </div>
              </div>

              {tab === 'records' && (
                <section className="drawer-records" role="tabpanel">
                  <div className="search-box search-box-sm">
                    <Search size={15} aria-hidden="true" />
                    <input
                      type="search"
                      value={query}
                      onChange={(event) => {
                        setQuery(event.target.value);
                        setVisible(8);
                      }}
                      placeholder={`Search ${detail.records.length} records`}
                      aria-label="Search records in this copy"
                    />
                  </div>

                  {shownRecords.length === 0 && (
                    <div className="empty-inline">
                      No records match “{query}”.{' '}
                      <button type="button" className="text-button" onClick={() => setQuery('')}>
                        Clear search
                      </button>
                    </div>
                  )}

                  <div className="snapshot-records">
                    {shownRecords.map((record, index) => {
                      const fieldEntries = Object.entries(record.fields).filter(
                        ([key, value]) => !(key === 'title' && value === record.title),
                      );
                      return (
                        <article className="snapshot-record" key={record.id}>
                          <header>
                            <span className="record-number">{String(index + 1).padStart(2, '0')}</span>
                            <div>
                              <h4>{record.title}</h4>
                              <code className="id-chip">ID {record.id}</code>
                            </div>
                          </header>
                          {fieldEntries.length > 0 && (
                            <dl className="field-grid">
                              {fieldEntries.map(([key, value]) => {
                                const isLink = /(^|_)url$/i.test(key) && /^https?:\/\//i.test(value);
                                return (
                                  <div className="field-pair" key={key}>
                                    <dt>{fieldLabel(key)}</dt>
                                    <dd>
                                      {isLink ? (
                                        <a href={value} target="_blank" rel="noreferrer" className="inline-link">
                                          {value} <ExternalLink size={12} aria-hidden="true" />
                                        </a>
                                      ) : (
                                        prettyValue(value)
                                      )}
                                    </dd>
                                  </div>
                                );
                              })}
                            </dl>
                          )}
                        </article>
                      );
                    })}
                  </div>

                  {filteredRecords.length > visible && (
                    <button type="button" className="btn btn-ghost btn-block" onClick={() => setVisible((v) => v + 10)}>
                      Show {Math.min(10, filteredRecords.length - visible)} more of {filteredRecords.length} records
                    </button>
                  )}
                  {filteredRecords.length > 0 && filteredRecords.length <= visible && detail.records.length > 8 && (
                    <p className="list-end">End of this copy · {filteredRecords.length} records shown</p>
                  )}
                </section>
              )}

              {tab === 'raw' && (
                <section className="drawer-raw" role="tabpanel">
                  <p className="raw-caption">
                    <FileText size={15} aria-hidden="true" />
                    {detail.rawTruncated
                      ? 'Preview limited to 120,000 characters. Download the file for the complete response.'
                      : 'The response exactly as it was received from the publisher.'}
                  </p>
                  <pre className="raw-pre" tabIndex={0} aria-label="Raw response">
                    {rawPretty}
                  </pre>
                </section>
              )}
            </>
          )}
        </div>
      </aside>
    </div>,
    document.body,
  );
}
