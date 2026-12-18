import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowLeftRight,
  ChevronDown,
  Download,
  Eye,
  FileCheck2,
  Search,
  X,
} from 'lucide-react';
import type { RecordSearchHit, SnapshotMeta, SourceSummary } from '../../shared';
import {
  api,
  compareUrl,
  fieldLabel,
  formatBytes,
  formatDate,
  formatDateTime,
  formatShortDateTime,
  timeAgo,
} from '../lib';
import { Link } from '../components/Link';
import { SourceGlyph } from '../components/SourceGlyph';
import { Counts } from '../components/Counts';
import { SnapshotDrawer } from '../components/SnapshotDrawer';
import { ErrorPanel, PageLoading } from '../components/Feedback';

interface ArchiveProps {
  tick: number;
}

export function Archive({ tick }: ArchiveProps) {
  const [mode, setMode] = useState<'copies' | 'records'>('copies');
  const [snapshots, setSnapshots] = useState<SnapshotMeta[] | null>(null);
  const [sources, setSources] = useState<SourceSummary[]>([]);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [sourceFilter, setSourceFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [inspectId, setInspectId] = useState<number | null>(null);

  // Global record search across historical snapshots
  const [recordQuery, setRecordQuery] = useState('');
  const [recordHits, setRecordHits] = useState<RecordSearchHit[] | null>(null);
  const [recordSearching, setRecordSearching] = useState(false);
  const [recordSearchError, setRecordSearchError] = useState('');

  useEffect(() => {
    let alive = true;
    setError('');
    Promise.all([
      api<SnapshotMeta[]>('/api/snapshots'),
      api<SourceSummary[]>('/api/sources').catch(() => [] as SourceSummary[]),
    ])
      .then(([snapshotData, sourceData]) => {
        if (!alive) return;
        setSnapshots(snapshotData);
        setSources(sourceData);
      })
      .catch((err: Error) => {
        if (alive) setError(err.message);
      });
    return () => {
      alive = false;
    };
  }, [tick, reloadKey]);

  const filtered = useMemo(() => {
    if (!snapshots) return [];
    const q = search.trim().toLowerCase();
    return snapshots.filter((snapshot) => {
      if (sourceFilter !== 'all' && snapshot.sourceId !== sourceFilter) return false;
      if (!q) return true;
      return [snapshot.sourceName ?? '', snapshot.note ?? '', `v${snapshot.version}`, snapshot.kind, snapshot.capturedAt]
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [snapshots, sourceFilter, search]);

  const stats = useMemo(() => {
    const list = snapshots ?? [];
    const bytes = list.reduce((sum, item) => sum + item.rawBytes, 0);
    const sourceCount = new Set(list.map((item) => item.sourceId)).size;
    const oldest =
      list.length > 0
        ? list.reduce((min, item) => (item.capturedAt < min ? item.capturedAt : min), list[0].capturedAt)
        : null;
    const backfilled = list.filter((item) => item.kind === 'backfill').length;
    return { copies: list.length, bytes, sourceCount, oldest, backfilled };
  }, [snapshots]);

  const hasFilters = sourceFilter !== 'all' || search.trim() !== '';
  const clearFilters = () => {
    setSourceFilter('all');
    setSearch('');
  };

  const runRecordSearch = async (event?: FormEvent) => {
    event?.preventDefault();
    const q = recordQuery.trim();
    if (q.length < 2) {
      setRecordSearchError('Enter at least 2 characters to search archived records.');
      return;
    }
    setRecordSearching(true);
    setRecordSearchError('');
    try {
      const params = new URLSearchParams({ q, limit: '50' });
      if (sourceFilter !== 'all') params.set('source', sourceFilter);
      const data = await api<{ query: string; hits: RecordSearchHit[] }>(`/api/search?${params.toString()}`);
      setRecordHits(data.hits);
    } catch (err: any) {
      setRecordSearchError(err?.message || 'Search failed.');
    } finally {
      setRecordSearching(false);
    }
  };

  if (!snapshots && !error) return <PageLoading label="Opening the archive…" />;

  return (
    <div className="page archive-page">
      <header className="page-heading split-heading">
        <div>
          <p className="heading-note">Historical copies, kept on this computer</p>
          <h1>Archive</h1>
          <p className="lede">
            Every distinct version we have saved. Open a copy, download the original file or provenance manifest, or search values across historical snapshots.
          </p>
        </div>
        <div className="segmented" role="tablist" aria-label="Archive view mode">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'copies'}
            className={mode === 'copies' ? 'is-active' : ''}
            onClick={() => setMode('copies')}
          >
            Saved copies
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'records'}
            className={mode === 'records' ? 'is-active' : ''}
            onClick={() => setMode('records')}
          >
            Search inside records
          </button>
        </div>
      </header>

      {error && snapshots && <ErrorPanel message={error} onRetry={() => setReloadKey((k) => k + 1)} />}

      <div className="stat-strip archive-stat-strip panel" role="list" aria-label="Archive summary">
        <div className="stat-cell" role="listitem">
          <span>Copies saved</span>
          <b>{stats.copies}</b>
          <small>{stats.sourceCount} sources represented</small>
        </div>
        <div className="stat-cell" role="listitem">
          <span>Response data stored</span>
          <b>{formatBytes(stats.bytes)}</b>
          <small>Gzip-archived responses</small>
        </div>
        <div className="stat-cell" role="listitem">
          <span>Backfilled copies</span>
          <b>{stats.backfilled}</b>
          <small>Rebuilt from archive queries</small>
        </div>
        <div className="stat-cell" role="listitem">
          <span>Oldest copy</span>
          <b className="stat-text">{stats.oldest ? formatDate(stats.oldest) : '—'}</b>
          <small>{stats.oldest ? formatDateTime(stats.oldest) : 'No copies yet'}</small>
        </div>
      </div>

      {mode === 'copies' ? (
        <>
          <div className="filter-bar archive-filter panel">
            <div className="select-wrap select-wrap-compact">
              <select value={sourceFilter} onChange={(event) => setSourceFilter(event.target.value)} aria-label="Filter archive by source">
                <option value="all">All sources</option>
                {sources.map((source) => (
                  <option key={source.id} value={source.id}>
                    {source.name}
                  </option>
                ))}
              </select>
              <ChevronDown size={15} aria-hidden="true" />
            </div>
            <div className="search-box search-box-sm">
              <Search size={15} aria-hidden="true" />
              <input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search by source, version or note"
                aria-label="Search the archive"
              />
              {search && (
                <button type="button" className="search-clear" onClick={() => setSearch('')} aria-label="Clear archive search">
                  <X size={13} />
                </button>
              )}
            </div>
            <span className="filter-result">
              {filtered.length} of {snapshots?.length ?? 0} cop{filtered.length === 1 ? 'y' : 'ies'}
            </span>
          </div>

          {!snapshots ? (
            error ? <ErrorPanel message={error} onRetry={() => setReloadKey((k) => k + 1)} /> : null
          ) : (
            <div className="panel archive-ledger">
              <div className="table-scroll">
                <div className="archive-inner">
                  <div className="archive-grid archive-head" aria-hidden="true">
                    <span>Captured (UTC)</span>
                    <span>Source</span>
                    <span>Version</span>
                    <span>Records</span>
                    <span>Changes in this version</span>
                    <span>Method</span>
                    <span className="align-right">Actions</span>
                  </div>

                  {filtered.map((snapshot) => {
                    const fmt = (snapshot.rawFormat || 'json').toUpperCase();
                    return (
                      <div className="archive-grid archive-row" key={snapshot.id}>
                        <div className="archive-cell-date" data-label="Captured">
                          <span className="cell-strong">{formatShortDateTime(snapshot.capturedAt)}</span>
                          <span className="cell-sub">
                            {timeAgo(snapshot.capturedAt)} · {formatBytes(snapshot.rawBytes)} {fmt}
                          </span>
                        </div>
                        <div className="archive-cell-source" data-label="Source">
                          <SourceGlyph glyph={snapshot.sourceGlyph ?? 'feed'} color={snapshot.sourceColor ?? '#56636D'} size="xs" />
                          <Link to={`/sources/${snapshot.sourceId}`} className="archive-source-link">
                            {snapshot.sourceName}
                          </Link>
                        </div>
                        <div data-label="Version">
                          <span className="ver-chip">v{snapshot.version}</span>
                        </div>
                        <div className="cell-number archive-records" data-label="Records">
                          {snapshot.recordCount}
                        </div>
                        <div data-label="Changes">
                          {snapshot.prevSnapshotId ? (
                            <Counts size="sm" added={snapshot.added} modified={snapshot.modified} removed={snapshot.removed} />
                          ) : (
                            <span className="cell-sub">Baseline copy</span>
                          )}
                        </div>
                        <div data-label="Method">
                          <span
                            className={`tag ${snapshot.kind === 'backfill' ? 'tag-backfill' : 'tag-live'}`}
                            title={snapshot.note ?? undefined}
                          >
                            {snapshot.kind === 'backfill' ? 'Backfilled' : 'Live capture'}
                          </span>
                        </div>
                        <div className="archive-actions" data-label="Actions">
                          <button type="button" className="btn btn-ghost btn-xs" onClick={() => setInspectId(snapshot.id)}>
                            <Eye size={13} /> View
                          </button>
                          {snapshot.prevSnapshotId && (
                            <Link
                              to={compareUrl({ source: snapshot.sourceId, from: snapshot.prevSnapshotId, to: snapshot.id })}
                              className="btn btn-ghost btn-xs"
                            >
                              <ArrowLeftRight size={13} /> Compare
                            </Link>
                          )}
                          <a
                            className="icon-btn icon-btn-sm"
                            href={`/api/snapshots/${snapshot.id}/download`}
                            title={`Download raw ${fmt} for ${snapshot.sourceName}, version ${snapshot.version}`}
                            aria-label={`Download raw ${fmt} for ${snapshot.sourceName}, version ${snapshot.version}`}
                          >
                            <Download size={14} />
                          </a>
                          <a
                            className="icon-btn icon-btn-sm"
                            href={`/api/snapshots/${snapshot.id}/manifest?download=1`}
                            title={`Download provenance manifest for version ${snapshot.version}`}
                            aria-label={`Download provenance manifest for version ${snapshot.version}`}
                          >
                            <FileCheck2 size={14} />
                          </a>
                        </div>
                      </div>
                    );
                  })}

                  {filtered.length === 0 && (
                    <div className="empty-inline-box ledger-empty">
                      <h3>No copies match these filters.</h3>
                      <p>Try another source or clear the search.</p>
                      {hasFilters && (
                        <button type="button" className="btn btn-ghost btn-sm" onClick={clearFilters}>
                          Clear filters
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </>
      ) : (
        <section className="panel global-search-panel" aria-label="Search across archived records">
          <form className="filter-bar global-search-form" onSubmit={runRecordSearch}>
            <div className="select-wrap select-wrap-compact">
              <select value={sourceFilter} onChange={(event) => setSourceFilter(event.target.value)} aria-label="Limit search to source">
                <option value="all">All sources</option>
                {sources.map((source) => (
                  <option key={source.id} value={source.id}>
                    {source.name}
                  </option>
                ))}
              </select>
              <ChevronDown size={15} aria-hidden="true" />
            </div>
            <div className="search-box">
              <Search size={15} aria-hidden="true" />
              <input
                type="search"
                value={recordQuery}
                onChange={(event) => setRecordQuery(event.target.value)}
                placeholder="Search IDs, titles, agencies, or values across past versions"
                aria-label="Search archived records"
              />
            </div>
            <button type="submit" className="btn btn-primary btn-sm" disabled={recordSearching}>
              {recordSearching ? 'Searching…' : 'Search archive'}
            </button>
          </form>

          {recordSearchError && (
            <div className="inline-error global-search-error" role="alert">
              <p>{recordSearchError}</p>
            </div>
          )}

          {recordHits === null ? (
            <div className="empty-inline-box">
              <h3>Search inside archived snapshots</h3>
              <p>Find which versions and sources contain a specific record ID, keyword, place, or agency across the saved archive.</p>
            </div>
          ) : recordHits.length === 0 ? (
            <div className="empty-inline-box">
              <h3>No archived records matched “{recordQuery}”.</h3>
              <p>Try a broader term or switch to All sources.</p>
            </div>
          ) : (
            <div className="search-hits-list">
              <div className="search-hits-count">
                {recordHits.length} match{recordHits.length === 1 ? '' : 'es'} across saved snapshots
              </div>
              {recordHits.map((hit) => (
                <article className="search-hit-row" key={`${hit.snapshotId}-${hit.recordId}`}>
                  <div className="search-hit-main">
                    <div className="search-hit-meta">
                      <SourceGlyph glyph={hit.sourceGlyph} color={hit.sourceColor} size="xs" />
                      <Link to={`/sources/${hit.sourceId}`} className="search-hit-source">
                        {hit.sourceName}
                      </Link>
                      <span className="ver-chip">v{hit.version}</span>
                      <span className="cell-sub">{formatShortDateTime(hit.capturedAt)}</span>
                    </div>
                    <h4>{hit.recordTitle}</h4>
                    <div className="search-hit-fields">
                      <code className="id-chip">ID {hit.recordId}</code>
                      {hit.matchedFields.map((field) => (
                        <span key={field.field} className="search-hit-field">
                          <b>{fieldLabel(field.field)}:</b> {field.value.slice(0, 120)}
                        </span>
                      ))}
                    </div>
                  </div>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setInspectId(hit.snapshotId)}>
                    <Eye size={14} /> Open v{hit.version}
                  </button>
                </article>
              ))}
            </div>
          )}
        </section>
      )}

      <section className="method-note panel" aria-labelledby="how-copies-work">
        <div className="method-head">
          <h2 id="how-copies-work">How a copy is made</h2>
          <p>Three steps keep every change traceable back to the publisher’s response.</p>
        </div>
        <ol className="method-steps">
          <li>
            <span className="method-num">1</span>
            <div>
              <h3>Fetch the public feed</h3>
              <p>Each sweep requests the URL shown on the source page. The complete response is stored gzip-compressed along with its HTTP status, headers, and SHA-256 hash.</p>
            </div>
          </li>
          <li>
            <span className="method-num">2</span>
            <div>
              <h3>Normalize records</h3>
              <p>JSON, CSV, and TSV records are reduced to a stable ID, title, and schema-tracked fields. Ignored fields and envelope noise do not create false versions.</p>
            </div>
          </li>
          <li>
            <span className="method-num">3</span>
            <div>
              <h3>Compare and save</h3>
              <p>If records or columns differ from the latest copy, we save a new version, compute field and schema diffs, and dispatch any matching watch alerts.</p>
            </div>
          </li>
        </ol>
        <p className="method-foot">
          Backfilled copies are rebuilt after the fact from official archive queries so a new archive can show recent history. They are always labeled and never counted as live captures.
        </p>
      </section>

      {inspectId !== null && <SnapshotDrawer snapshotId={inspectId} onClose={() => setInspectId(null)} />}
    </div>
  );
}
