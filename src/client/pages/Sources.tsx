import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, Plus, Search } from 'lucide-react';
import type { SourceSummary } from '../../shared';
import type { Notify } from '../types';
import { api, navigate, sourceStatus, timeAgo } from '../lib';
import { Link } from '../components/Link';
import { SourceGlyph } from '../components/SourceGlyph';
import { MiniBars } from '../components/Charts';
import { AddSourceModal } from '../components/AddSourceModal';
import { ErrorPanel, PageLoading } from '../components/Feedback';

interface SourcesProps {
  tick: number;
  onChanged: () => void;
  notify: Notify;
}

type StatusFilter = 'all' | 'live' | 'changed' | 'error';

export function Sources({ tick, onChanged, notify }: SourcesProps) {
  const [sources, setSources] = useState<SourceSummary[] | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('All categories');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [addOpen, setAddOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    setError('');
    api<SourceSummary[]>('/api/sources')
      .then((data) => {
        if (alive) setSources(data);
      })
      .catch((err: Error) => {
        if (alive) setError(err.message);
      });
    return () => {
      alive = false;
    };
  }, [tick, reloadKey]);

  const categories = useMemo(() => {
    if (!sources) return [];
    return Array.from(new Set(sources.map((source) => source.category))).sort();
  }, [sources]);

  const counts = useMemo(() => {
    const list = sources ?? [];
    const keys = list.map((source) => sourceStatus(source).key);
    return {
      all: list.length,
      live: keys.filter((key) => key === 'live' || key === 'pending').length,
      changed: keys.filter((key) => key === 'changed').length,
      error: keys.filter((key) => key === 'error').length,
    };
  }, [sources]);

  const filtered = useMemo(() => {
    if (!sources) return [];
    const q = query.trim().toLowerCase();
    return sources.filter((source) => {
      const key = sourceStatus(source).key;
      if (statusFilter === 'changed' && key !== 'changed') return false;
      if (statusFilter === 'live' && key !== 'live' && key !== 'pending') return false;
      if (statusFilter === 'error' && key !== 'error') return false;
      if (category !== 'All categories' && source.category !== category) return false;
      if (!q) return true;
      return [source.name, source.agency, source.jurisdiction, source.category, source.description]
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [sources, query, category, statusFilter]);

  const hasFilters = query.trim() !== '' || category !== 'All categories' || statusFilter !== 'all';
  const clearFilters = () => {
    setQuery('');
    setCategory('All categories');
    setStatusFilter('all');
  };

  const statusTabs: { key: StatusFilter; label: string }[] = [
    { key: 'all', label: 'All' },
    { key: 'changed', label: 'Changed' },
    { key: 'live', label: 'Live' },
    { key: 'error', label: 'Needs attention' },
  ];

  if (!sources && !error) return <PageLoading label="Loading sources…" />;

  return (
    <div className="page sources-page">
      <header className="page-heading split-heading">
        <div>
          <h1>Sources</h1>
          <p className="lede">
            Public feeds under continuous watch. Every source keeps its own copies, so you can follow one dataset without losing the rest.
          </p>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => setAddOpen(true)}>
          <Plus size={16} /> Add a source
        </button>
      </header>

      {error && sources && <ErrorPanel message={error} onRetry={() => setReloadKey((k) => k + 1)} />}

      <div className="filter-bar panel">
        <div className="search-box">
          <Search size={16} aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search by name, agency or topic"
            aria-label="Search sources"
          />
        </div>
        <div className="select-wrap select-wrap-compact">
          <select value={category} onChange={(event) => setCategory(event.target.value)} aria-label="Filter by category">
            <option>All categories</option>
            {categories.map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
          <ChevronDown size={15} aria-hidden="true" />
        </div>
        <div className="status-tabs" role="group" aria-label="Filter by status">
          {statusTabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              className={`status-tab ${statusFilter === tab.key ? 'is-active' : ''}`}
              onClick={() => setStatusFilter(tab.key)}
              aria-pressed={statusFilter === tab.key}
            >
              {tab.label}
              <span>{counts[tab.key]}</span>
            </button>
          ))}
        </div>
      </div>

      {sources && (
        <div className="ledger panel sources-ledger">
          <div className="ledger-head sources-grid" aria-hidden="true">
            <span>Source</span>
            <span>Publisher</span>
            <span className="align-right">Records</span>
            <span className="align-right">Versions</span>
            <span className="align-right">Changes</span>
            <span>Last 14 days</span>
            <span>Status</span>
          </div>

          {filtered.map((source) => {
            const status = sourceStatus(source);
            return (
              <Link key={source.id} to={`/sources/${source.id}`} className="source-row sources-grid">
                <div className="source-cell-main" data-label="Source">
                  <SourceGlyph glyph={source.glyph} color={source.color} size="md" />
                  <div className="source-cell-text">
                    <h3>{source.name}</h3>
                    <p>{source.description}</p>
                    <div className="source-mobile-meta">
                      <span>{source.agency}</span>
                      <span>{source.jurisdiction}</span>
                    </div>
                  </div>
                </div>
                <div className="source-cell-publisher" data-label="Publisher">
                  <p className="cell-strong">{source.agency}</p>
                  <p className="cell-sub">
                    {source.jurisdiction} · {source.category}
                  </p>
                </div>
                <div className="cell-number" data-label="Records">
                  {source.recordCount.toLocaleString('en-US')}
                </div>
                <div className="cell-number" data-label="Versions">
                  {source.snapshotCount}
                </div>
                <div className="cell-number" data-label="Changes">
                  {source.changeCount}
                </div>
                <div className="cell-spark" data-label="Last 14 days">
                  <MiniBars days={source.changeDays} label={`${source.name}: changes per day over the last 14 days`} />
                </div>
                <div className="cell-status" data-label="Status">
                  <span className={`status-pill status-${status.key}`}>
                    <i aria-hidden="true" />
                    {status.label}
                  </span>
                  <span className="cell-sub">
                    {source.paused
                      ? 'Automatic checks paused'
                      : source.status === 'error'
                        ? `Next try ${timeAgo(source.nextCheckAt)}`
                        : `Checked ${timeAgo(source.lastCheckedAt)}`}
                  </span>
                </div>
              </Link>
            );
          })}

          {filtered.length === 0 && (
            <div className="empty-inline-box ledger-empty">
              <h3>No sources match these filters.</h3>
              <p>Try a different search, category or status.</p>
              <button type="button" className="btn btn-ghost btn-sm" onClick={clearFilters}>
                Clear filters
              </button>
            </div>
          )}
        </div>
      )}

      <div className="sources-foot">
        <p>
          {hasFilters
            ? `Showing ${filtered.length} of ${sources?.length ?? 0} sources.`
            : `Showing all ${sources?.length ?? 0} sources. Built-in sources are checked automatically; custom sources follow the schedule you choose.`}
        </p>
        <button type="button" className="text-link as-button" onClick={() => setAddOpen(true)}>
          Have a public JSON, CSV, or TSV feed? Add it to the watch list.
        </button>
      </div>

      {addOpen && (
        <AddSourceModal
          onClose={() => setAddOpen(false)}
          onCreated={(id, name) => {
            setAddOpen(false);
            notify('success', `${name} is now being watched.`, 'A baseline copy was saved. The next check follows your schedule.');
            onChanged();
            navigate(`/sources/${id}`);
          }}
        />
      )}
    </div>
  );
}
