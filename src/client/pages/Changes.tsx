import { useEffect, useMemo, useState } from 'react';
import { CalendarDays, ChevronDown, Search, X } from 'lucide-react';
import type { ChangeEvent, SourceSummary } from '../../shared';
import { api, formatDayHeading, formatDayLabel } from '../lib';
import { ChangeCard } from '../components/ChangeCard';
import { ErrorPanel, PageLoading } from '../components/Feedback';

interface ChangesProps {
  query: URLSearchParams;
  tick: number;
}

type TypeFilter = 'all' | 'added' | 'modified' | 'removed';

const TYPE_TABS: { key: TypeFilter; label: string; countKey: 'all' | 'added' | 'modified' | 'removed' }[] = [
  { key: 'all', label: 'All changes', countKey: 'all' },
  { key: 'added', label: 'Added', countKey: 'added' },
  { key: 'modified', label: 'Updated', countKey: 'modified' },
  { key: 'removed', label: 'Removed', countKey: 'removed' },
];

export function Changes({ query, tick }: ChangesProps) {
  const queryKey = query.toString();
  const initialSource = query.get('source') || 'all';
  const initialDay = query.get('day') || '';

  const [events, setEvents] = useState<ChangeEvent[] | null>(null);
  const [sources, setSources] = useState<SourceSummary[]>([]);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [sourceFilter, setSourceFilter] = useState(initialSource);
  const [dayFilter, setDayFilter] = useState(initialDay);
  const [search, setSearch] = useState('');

  useEffect(() => {
    setTypeFilter('all');
    setSourceFilter(query.get('source') || 'all');
    setDayFilter(query.get('day') || '');
    setSearch('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryKey]);

  useEffect(() => {
    let alive = true;
    setError('');
    Promise.all([
      api<ChangeEvent[]>('/api/changes?limit=300'),
      api<SourceSummary[]>('/api/sources').catch(() => [] as SourceSummary[]),
    ])
      .then(([changeData, sourceData]) => {
        if (!alive) return;
        setEvents(changeData);
        setSources(sourceData);
      })
      .catch((err: Error) => {
        if (alive) setError(err.message);
      });
    return () => {
      alive = false;
    };
  }, [tick, reloadKey]);

  const base = useMemo(() => {
    if (!events) return [];
    const q = search.trim().toLowerCase();
    return events.filter((event) => {
      if (sourceFilter !== 'all' && event.sourceId !== sourceFilter) return false;
      if (dayFilter && event.detectedAt.slice(0, 10) !== dayFilter) return false;
      if (!q) return true;
      if (event.sourceName.toLowerCase().includes(q)) return true;
      if (event.headline.toLowerCase().includes(q)) return true;
      return event.items.some((item) => {
        if (item.title.toLowerCase().includes(q) || item.id.toLowerCase().includes(q)) return true;
        return item.fields.some(
          (field) =>
            (field.before ?? '').toLowerCase().includes(q) || (field.after ?? '').toLowerCase().includes(q),
        );
      });
    });
  }, [events, sourceFilter, dayFilter, search]);

  const typeCounts = useMemo(() => {
    return {
      all: base.length,
      added: base.filter((event) => event.added > 0).length,
      modified: base.filter((event) => event.modified > 0).length,
      removed: base.filter((event) => event.removed > 0).length,
    };
  }, [base]);

  const filtered = useMemo(
    () => (typeFilter === 'all' ? base : base.filter((event) => event[typeFilter] > 0)),
    [base, typeFilter],
  );

  const groups = useMemo(() => {
    const map = new Map<string, ChangeEvent[]>();
    for (const event of filtered) {
      const day = event.detectedAt.slice(0, 10);
      const list = map.get(day);
      if (list) list.push(event);
      else map.set(day, [event]);
    }
    return Array.from(map.entries());
  }, [filtered]);

  const recordChanges = useMemo(
    () => filtered.reduce((sum, event) => sum + event.added + event.modified + event.removed, 0),
    [filtered],
  );

  const activeSource = sources.find((source) => source.id === sourceFilter);
  const hasFilters = typeFilter !== 'all' || sourceFilter !== 'all' || Boolean(dayFilter) || search.trim() !== '';
  const clearFilters = () => {
    setTypeFilter('all');
    setSourceFilter('all');
    setDayFilter('');
    setSearch('');
  };

  if (!events && !error) return <PageLoading label="Reading the change log…" />;

  return (
    <div className="page changes-page">
      <header className="page-heading split-heading">
        <div>
          <h1>Change log</h1>
          <p className="lede">
            Every detected change, newest first. Open any event to read the field-level comparison or inspect the copies it came from.
          </p>
        </div>
      </header>

      {error && events && <ErrorPanel message={error} onRetry={() => setReloadKey((k) => k + 1)} />}

      <div className="filter-bar changes-filter panel">
        <div className="segmented type-segmented" role="tablist" aria-label="Filter changes by kind">
          {TYPE_TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={typeFilter === tab.key}
              className={`${typeFilter === tab.key ? 'is-active' : ''} tab-${tab.key}`}
              onClick={() => setTypeFilter(tab.key)}
            >
              {tab.label}
              <span className="seg-count">{typeCounts[tab.countKey]}</span>
            </button>
          ))}
        </div>
        <div className="filter-bar-right">
          <div className="select-wrap select-wrap-compact">
            <select value={sourceFilter} onChange={(event) => setSourceFilter(event.target.value)} aria-label="Filter by source">
              <option value="all">All sources</option>
              {sources.map((source) => (
                <option key={source.id} value={source.id}>
                  {source.name}
                </option>
              ))}
              {sourceFilter !== 'all' && !sources.some((source) => source.id === sourceFilter) && (
                <option value={sourceFilter}>Selected source</option>
              )}
            </select>
            <ChevronDown size={15} aria-hidden="true" />
          </div>
          <div className="search-box search-box-sm">
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search records, IDs or fields"
              aria-label="Search the change log"
            />
          </div>
        </div>
      </div>

      {hasFilters && (
        <div className="active-filters">
          <span className="active-filters-label">
            {filtered.length} event{filtered.length === 1 ? '' : 's'} · {recordChanges.toLocaleString('en-US')} record change
            {recordChanges === 1 ? '' : 's'}
          </span>
          {sourceFilter !== 'all' && (
            <button
              type="button"
              className="filter-chip"
              onClick={() => setSourceFilter('all')}
              title="Show all sources"
            >
              Source: {activeSource?.name ?? sourceFilter}
              <X size={12} aria-hidden="true" />
            </button>
          )}
          {dayFilter && (
            <button type="button" className="filter-chip" onClick={() => setDayFilter('')} title="Remove day filter">
              <CalendarDays size={12} aria-hidden="true" />
              {formatDayLabel(dayFilter)}
              <X size={12} aria-hidden="true" />
            </button>
          )}
          {search.trim() && (
            <button type="button" className="filter-chip" onClick={() => setSearch('')} title="Clear search">
              “{search.trim()}”
              <X size={12} aria-hidden="true" />
            </button>
          )}
          <button type="button" className="text-button filter-clear" onClick={clearFilters}>
            Clear all filters
          </button>
        </div>
      )}

      {!events ? (
        error ? (
          <ErrorPanel message={error} onRetry={() => setReloadKey((k) => k + 1)} />
        ) : null
      ) : filtered.length === 0 ? (
        <div className="empty-state panel">
          <span className="empty-state-icon" aria-hidden="true">
            <Search size={22} />
          </span>
          <h2>No changes match these filters.</h2>
          <p>
            {events.length === 0
              ? 'The first sweeps only save baseline copies. Changes will appear here after a source differs from its latest copy.'
              : 'Try a wider date, another source, or a different kind of change.'}
          </p>
          {hasFilters && (
            <button type="button" className="btn btn-primary" onClick={clearFilters}>
              Clear all filters
            </button>
          )}
        </div>
      ) : (
        <div className="change-log">
          {groups.map(([day, dayEvents]) => {
            const heading = formatDayHeading(day);
            const dayRecords = dayEvents.reduce((sum, event) => sum + event.added + event.modified + event.removed, 0);
            return (
              <section className="day-group" key={day} aria-labelledby={`day-${day}`}>
                <div className="day-head">
                  <div className="day-title">
                    <h2 id={`day-${day}`}>{heading.full}</h2>
                    {heading.relative && <span className="day-relative">{heading.relative}</span>}
                  </div>
                  <p>
                    {dayEvents.length} event{dayEvents.length === 1 ? '' : 's'} · {dayRecords.toLocaleString('en-US')} record change
                    {dayRecords === 1 ? '' : 's'}
                  </p>
                </div>
                <div className="day-list">
                  {dayEvents.map((event) => (
                    <ChangeCard key={event.id} change={event} />
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}

      <p className="page-note">
        Times are shown in UTC. Backfilled comparisons are rebuilt from the publisher’s archive queries and marked “Backfilled”. “Removed” means a record is in the earlier copy but not the later one, which can also happen when a record leaves a rolling feed window.
      </p>
    </div>
  );
}
