import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  Check,
  ChevronDown,
  Download,
  Eye,
  FileCheck2,
  Search,
  X,
} from 'lucide-react';
import type {
  CompareResult,
  OverviewData,
  SnapshotMeta,
  SourceDetail as SourceDetailData,
} from '../../shared';
import {
  api,
  compareUrl,
  formatBytes,
  formatDateTime,
  formatShortDateTime,
  navigate,
  shortHash,
  timeAgo,
} from '../lib';
import { Link } from '../components/Link';
import { SourceGlyph } from '../components/SourceGlyph';
import { Counts } from '../components/Counts';
import { DiffItemCard, SchemaChangesBanner } from '../components/Diff';
import { SnapshotDrawer } from '../components/SnapshotDrawer';
import { ErrorPanel, PageLoading } from '../components/Feedback';

interface CompareProps {
  query: URLSearchParams;
  tick: number;
}

type CompareType = 'all' | 'added' | 'modified' | 'removed';

function itemMatches(item: { title: string; id: string; fields: { before: string | null; after: string | null }[] }, q: string): boolean {
  if (item.title.toLowerCase().includes(q) || item.id.toLowerCase().includes(q)) return true;
  return item.fields.some(
    (field) => (field.before ?? '').toLowerCase().includes(q) || (field.after ?? '').toLowerCase().includes(q),
  );
}

function VersionSelect({
  label,
  value,
  snapshots,
  onChange,
  id,
}: {
  label: string;
  value: number;
  snapshots: SnapshotMeta[];
  onChange: (id: number) => void;
  id: string;
}) {
  return (
    <div className="version-pick">
      <label htmlFor={id}>{label}</label>
      <div className="select-wrap">
        <select id={id} value={value} onChange={(event) => onChange(Number(event.target.value))}>
          {snapshots.map((snapshot, index) => (
            <option key={snapshot.id} value={snapshot.id}>
              v{snapshot.version} · {formatShortDateTime(snapshot.capturedAt)} · {snapshot.recordCount} records
              {index === 0 ? ' · latest' : ''}
            </option>
          ))}
        </select>
        <ChevronDown size={16} aria-hidden="true" />
      </div>
    </div>
  );
}

export function Compare({ query, tick }: CompareProps) {
  const queryKey = query.toString();
  const fromParam = query.get('from') ?? '';
  const toParam = query.get('to') ?? '';

  const [result, setResult] = useState<CompareResult | null>(null);
  const [snapshots, setSnapshots] = useState<SnapshotMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [typeFilter, setTypeFilter] = useState<CompareType>('all');
  const [search, setSearch] = useState('');
  const [visibleCount, setVisibleCount] = useState(8);
  const [inspectId, setInspectId] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    setTypeFilter('all');
    setSearch('');
    setVisibleCount(8);

    const load = async () => {
      try {
        if (!fromParam || !toParam) {
          const overview = await api<OverviewData>('/api/overview');
          const candidate = overview.sources.find((source) => source.snapshotCount >= 2) ?? overview.sources[0];
          if (!candidate) throw new Error('There are no sources to compare yet.');
          const detail = await api<SourceDetailData>(`/api/sources/${encodeURIComponent(candidate.id)}`);
          const list = detail.snapshots;
          if (list.length === 0) throw new Error('This source has no saved copies yet.');
          const to = list[0];
          const from = list.find((item) => item.id === to.prevSnapshotId) ?? list[1] ?? list[0];
          if (alive) navigate(compareUrl({ source: candidate.id, from: from.id, to: to.id }), { replace: true });
          return;
        }
        const data = await api<CompareResult>(`/api/compare?from=${encodeURIComponent(fromParam)}&to=${encodeURIComponent(toParam)}`);
        if (!alive) return;
        setResult(data);
        setLoading(false);
        const detail = await api<SourceDetailData>(`/api/sources/${encodeURIComponent(data.source.id)}`);
        if (alive) setSnapshots(detail.snapshots);
      } catch (err: any) {
        if (!alive) return;
        setError(err?.message || 'Could not load this comparison.');
        setResult(null);
        setLoading(false);
      }
    };
    void load();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryKey, tick, reloadKey]);

  const filtered = useMemo(() => {
    if (!result) return [];
    const q = search.trim().toLowerCase();
    return result.items.filter((item) => {
      if (typeFilter !== 'all' && item.type !== typeFilter) return false;
      if (q && !itemMatches(item, q)) return false;
      return true;
    });
  }, [result, typeFilter, search]);

  useEffect(() => {
    setVisibleCount(8);
  }, [typeFilter, search, fromParam, toParam]);

  if (loading) return <PageLoading label="Comparing saved copies…" />;
  if (error || !result) {
    return (
      <div className="page compare-page">
        <Link to="/changes" className="back-link">
          <ArrowLeft size={14} /> Change log
        </Link>
        <ErrorPanel message={error || 'Could not load this comparison.'} onRetry={() => setReloadKey((k) => k + 1)} />
      </div>
    );
  }

  const { source, from, to, summary, schemaChanges, items } = result;
  const hasSnapshotOptions = snapshots.length > 0;
  const tabs: { key: CompareType; label: string; count: number }[] = [
    { key: 'all', label: 'All', count: summary.total },
    { key: 'added', label: 'Added', count: summary.added },
    { key: 'modified', label: 'Updated', count: summary.modified },
    { key: 'removed', label: 'Removed', count: summary.removed },
  ];
  const visibleItems = filtered.slice(0, visibleCount);
  const hasFilters = typeFilter !== 'all' || search.trim() !== '';
  const hasSchemaDelta =
    (schemaChanges?.addedColumns?.length ?? 0) > 0 || (schemaChanges?.removedColumns?.length ?? 0) > 0;
  const identical = summary.total === 0 && !hasSchemaDelta;

  const changeFrom = (id: number) => navigate(compareUrl({ source: source.id, from: id, to: to.id }));
  const changeTo = (id: number) => navigate(compareUrl({ source: source.id, from: from.id, to: id }));
  const swap = () => navigate(compareUrl({ source: source.id, from: to.id, to: from.id }));

  const exportBase = `/api/compare/export?from=${from.id}&to=${to.id}&type=${typeFilter}`;

  return (
    <div className="page compare-page">
      <Link to={`/sources/${source.id}`} className="back-link">
        <ArrowLeft size={14} /> {source.name}
      </Link>

      <header className="page-heading split-heading compare-heading">
        <div>
          <p className="heading-note">Side-by-side comparison · all times UTC</p>
          <h1>Compare versions</h1>
          <p className="lede">Choose any two saved copies. Every added, updated or removed record is matched by its stable ID.</p>
        </div>
        <div className="export-actions">
          <a className="btn btn-ghost btn-sm" href={`${exportBase}&format=csv`}>
            <Download size={14} /> Export diff CSV
          </a>
          <a className="btn btn-ghost btn-sm" href={`${exportBase}&format=json`}>
            <Download size={14} /> Export diff JSON
          </a>
        </div>
      </header>

      <section className="compare-bar panel" aria-label="Choose versions to compare">
        <div className="compare-source-row">
          <div className="compare-source">
            <SourceGlyph glyph={source.glyph} color={source.color} size="md" />
            <div>
              <span className="cell-sub">Versions of</span>
              <h2>{source.name}</h2>
            </div>
          </div>
          <Link to={`/sources/${source.id}`} className="text-link">
            Open source page
          </Link>
        </div>

        <div className="compare-selectors">
          {hasSnapshotOptions ? (
            <>
              <VersionSelect
                id="compare-from"
                label="Before"
                value={from.id}
                snapshots={snapshots}
                onChange={changeFrom}
              />
              <button type="button" className="swap-btn" onClick={swap} title="Swap before and after" aria-label="Swap before and after versions">
                <ArrowLeftRight size={17} />
              </button>
              <VersionSelect
                id="compare-to"
                label="After"
                value={to.id}
                snapshots={snapshots}
                onChange={changeTo}
              />
            </>
          ) : (
            <p className="cell-sub">Version list unavailable. Reload to choose other copies.</p>
          )}
        </div>

        <div className="compare-summary-row">
          <div className="compare-counts">
            <span className="compare-summary-label">What differs</span>
            <Counts added={summary.added} modified={summary.modified} removed={summary.removed} size="lg" />
          </div>
          <div className="compare-version-note">
            <span className="ver-chip">v{from.version}</span>
            <span>compared with</span>
            <span className="ver-chip">v{to.version}</span>
          </div>
        </div>
      </section>

      <div className="compare-grid">
        <main className="compare-main">
          <SchemaChangesBanner schemaChanges={schemaChanges} />

          <div className="diff-toolbar">
            <div className="segmented type-segmented" role="tablist" aria-label="Filter differences by kind">
              {tabs.map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={typeFilter === tab.key}
                  className={`${typeFilter === tab.key ? 'is-active' : ''} tab-${tab.key}`}
                  onClick={() => setTypeFilter(tab.key)}
                >
                  {tab.label}
                  <span className="seg-count">{tab.count}</span>
                </button>
              ))}
            </div>
            <div className="search-box search-box-sm diff-search">
              <Search size={15} aria-hidden="true" />
              <input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search changed records"
                aria-label="Search changed records"
              />
              {search && (
                <button type="button" className="search-clear" onClick={() => setSearch('')} aria-label="Clear search">
                  <X size={13} />
                </button>
              )}
            </div>
          </div>

          {identical ? (
            <div className="empty-state panel">
              <span className="empty-state-icon empty-state-ok" aria-hidden="true">
                <Check size={24} />
              </span>
              <h2>These two copies are identical.</h2>
              <p>
                {from.id === to.id
                  ? 'You selected the same version for both sides. Choose another version above to see differences.'
                  : 'Both versions hold the same normalized records. The raw responses may still differ in fields we ignore, such as request timestamps.'}
              </p>
            </div>
          ) : summary.total === 0 && hasSchemaDelta ? (
            <div className="empty-state panel">
              <span className="empty-state-icon" aria-hidden="true">
                <Check size={24} />
              </span>
              <h2>Only the schema changed between these copies.</h2>
              <p>All row values stayed the same, while the columns shown above were added or removed.</p>
            </div>
          ) : filtered.length === 0 ? (
            <div className="empty-state panel">
              <span className="empty-state-icon" aria-hidden="true">
                <Search size={22} />
              </span>
              <h2>No differences match these filters.</h2>
              <p>Try another kind of change or a different search.</p>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setTypeFilter('all');
                  setSearch('');
                }}
              >
                Clear filters
              </button>
            </div>
          ) : (
            <>
              <div className="diff-result-count" aria-live="polite">
                Showing {Math.min(visibleCount, filtered.length)} of {filtered.length} record{filtered.length === 1 ? '' : 's'}
                {hasFilters ? ` · ${items.length} in the full comparison` : ''}
              </div>
              <div className="diff-list">
                {visibleItems.map((item) => (
                  <DiffItemCard key={`${item.type}-${item.id}`} item={item} />
                ))}
              </div>
              {filtered.length > visibleCount ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-block load-more"
                  onClick={() => setVisibleCount((count) => count + 8)}
                >
                  Show {Math.min(8, filtered.length - visibleCount)} more records
                </button>
              ) : (
                <p className="list-end">
                  End of comparison · {filtered.length} record{filtered.length === 1 ? '' : 's'} shown
                </p>
              )}
            </>
          )}
        </main>

        <aside className="compare-aside">
          <div className="panel meta-card">
            <h3>Copies in this comparison</h3>
            {[
              { label: 'Before', snap: from },
              { label: 'After', snap: to },
            ].map(({ label, snap }) => {
              const fmt = (snap.rawFormat || 'json').toUpperCase();
              return (
                <div className="copy-meta" key={`${label}-${snap.id}`}>
                  <div className="copy-meta-head">
                    <span>{label}</span>
                    <span className="ver-chip">v{snap.version}</span>
                  </div>
                  <p className="copy-meta-date">{formatDateTime(snap.capturedAt)}</p>
                  <p className="copy-meta-sub">
                    {snap.recordCount} records · {formatBytes(snap.rawBytes)} {fmt} · {timeAgo(snap.capturedAt)}
                  </p>
                  <div className="copy-meta-row">
                    <span className={`tag ${snap.kind === 'backfill' ? 'tag-backfill' : 'tag-live'}`}>
                      {snap.kind === 'backfill' ? 'Backfilled' : 'Live capture'}
                    </span>
                    <code title={`Normalized SHA-256: ${snap.contentHash}`}>{shortHash(snap.contentHash)}</code>
                  </div>
                  <div className="copy-meta-actions">
                    <button type="button" className="btn btn-ghost btn-xs" onClick={() => setInspectId(snap.id)}>
                      <Eye size={13} /> Inspect
                    </button>
                    <a className="btn btn-ghost btn-xs" href={`/api/snapshots/${snap.id}/download`}>
                      <Download size={13} /> Raw {fmt}
                    </a>
                    <a className="btn btn-ghost btn-xs" href={`/api/snapshots/${snap.id}/manifest?download=1`}>
                      <FileCheck2 size={13} /> Manifest
                    </a>
                  </div>
                </div>
              );
            })}

            <p className="fineprint">
              How to read this: “Updated” shows the fields that differ, with removed text struck through and added text highlighted. “Removed” means the record is in the earlier copy but not the later one. In a rolling or ranked feed, a record can also leave the tracked window without being deleted by the publisher.
            </p>
          </div>
        </aside>
      </div>

      {inspectId !== null && <SnapshotDrawer snapshotId={inspectId} onClose={() => setInspectId(null)} />}
    </div>
  );
}
