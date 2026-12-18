import { Archive, ArrowUpRight } from 'lucide-react';
import type { OverviewData } from '../../shared';
import { Link } from '../components/Link';
import { ActivityBars } from '../components/Charts';
import { ChangeRow } from '../components/ChangeCard';
import { SourceGlyph } from '../components/SourceGlyph';
import { PageLoading } from '../components/Feedback';
import { navigate, sourceStatus } from '../lib';

interface OverviewProps {
  overview: OverviewData | null;
  loading: boolean;
  error: string;
  onRetry: () => void;
}

export function Overview({ overview, loading, error, onRetry }: OverviewProps) {
  if (loading && !overview) return <PageLoading label="Reading the record…" />;
  if (error && !overview) {
    return (
      <div className="page">
        <div className="error-panel panel" role="alert">
          <div>
            <h3>The overview could not be loaded.</h3>
            <p>{error}</p>
            <button type="button" className="btn btn-ghost btn-sm" onClick={onRetry}>
              Try again
            </button>
          </div>
        </div>
      </div>
    );
  }
  if (!overview) return null;

  const { totals, activity, recentChanges, sources } = overview;
  const healthy = sources.filter((source) => source.status === 'live').length;
  const errors = sources.filter((source) => source.status === 'error').length;

  return (
    <div className="page overview-page">
      <header className="page-heading overview-heading">
        <div>
          <p className="heading-note">
            <span className="pulse-pip" aria-hidden="true" />
            Watching {totals.sources} official sources
            <span className="dot-sep">·</span>
            all times UTC
          </p>
          <h1>The public record never sits still.</h1>
          <p className="lede">
            We keep a copy of every sweep. See what changed in government data, what stayed the same, and when.
          </p>
        </div>
      </header>

      <section className="pulse-panel" aria-labelledby="pulse-title">
        <div className="pulse-summary">
          <p className="pulse-kicker" id="pulse-title">
            Changes in the last 7 days
          </p>
          <div className="pulse-number-row">
            <span className="pulse-number">{totals.changes7d}</span>
            <span className="pulse-number-label">
              change{totals.changes7d === 1 ? '' : 's'} detected
              <small>across {totals.recordsTracked.toLocaleString('en-US')} records in current copies</small>
            </span>
          </div>
          <div className="pulse-breakdown" aria-label="Record changes in the last 7 days">
            <div className="breakdown-item">
              <span className="breakdown-value tone-add">+{totals.added.toLocaleString('en-US')}</span>
              <span className="breakdown-label">records added</span>
            </div>
            <div className="breakdown-item">
              <span className="breakdown-value tone-mod">{totals.modified.toLocaleString('en-US')}</span>
              <span className="breakdown-label">records updated</span>
            </div>
            <div className="breakdown-item">
              <span className="breakdown-value tone-del">−{totals.removed.toLocaleString('en-US')}</span>
              <span className="breakdown-label">records removed</span>
            </div>
          </div>
          <p className="pulse-foot">
            {totals.changes24h} change{totals.changes24h === 1 ? '' : 's'} in the last 24 hours. Each one is kept as a comparison between two saved copies.
          </p>
        </div>

        <div className="pulse-chart-wrap">
          <div className="pulse-chart-head">
            <span>Record changes by day</span>
            <span>Last 14 days</span>
          </div>
          <ActivityBars days={activity} variant="hero" onSelect={(day) => navigate(`/changes?day=${day}`)} />
          <div className="pulse-legend" aria-hidden="true">
            <span><i className="legend-dot dot-add" />Added</span>
            <span><i className="legend-dot dot-mod" />Updated</span>
            <span><i className="legend-dot dot-del" />Removed</span>
            <span className="legend-hint">Select a day to open its changes</span>
          </div>
        </div>
      </section>

      <div className="overview-grid">
        <section className="panel changes-panel" aria-labelledby="latest-changes-title">
          <div className="section-head">
            <div>
              <h2 id="latest-changes-title">Latest changes</h2>
              <p>Newest first, across every source.</p>
            </div>
            <Link to="/changes" className="text-link">
              View change log
            </Link>
          </div>
          {recentChanges.length === 0 ? (
            <div className="empty-inline-box">
              <h3>No changes recorded yet.</h3>
              <p>The first sweep saves a baseline copy of each source. Differences appear after the next change.</p>
            </div>
          ) : (
            <div className="change-rows">
              {recentChanges.map((change) => (
                <ChangeRow key={change.id} change={change} />
              ))}
            </div>
          )}
          {recentChanges.length > 0 && (
            <div className="panel-foot-link">
              <Link to="/changes" className="text-link">
                All {totals.changes} change events
              </Link>
            </div>
          )}
        </section>

        <aside className="panel watch-panel" aria-labelledby="watch-title">
          <div className="section-head">
            <div>
              <h2 id="watch-title">Sources under watch</h2>
              <p>
                {healthy} of {sources.length} reporting normally
                {errors > 0 ? ` · ${errors} need${errors === 1 ? 's' : ''} attention` : ''}.
              </p>
            </div>
          </div>
          <ul className="watch-list">
            {sources.map((source) => {
              const status = sourceStatus(source);
              return (
                <li key={source.id}>
                  <Link to={`/sources/${source.id}`} className="watch-row">
                    <SourceGlyph glyph={source.glyph} color={source.color} size="sm" />
                    <span className="watch-text">
                      <span className="watch-name">{source.name}</span>
                      <span className="watch-sub">
                        {source.jurisdiction} · {source.recordCount.toLocaleString('en-US')} records
                      </span>
                    </span>
                    <span className={`status-pin status-${status.key}`} title={status.label}>
                      <i aria-hidden="true" />
                      <span>{status.key === 'changed' ? 'Changed' : status.key === 'live' ? 'Live' : status.label}</span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
          <Link to="/archive" className="watch-archive">
            <span className="watch-archive-icon" aria-hidden="true">
              <Archive size={18} />
            </span>
            <span>
              <b>{totals.snapshots} saved copies</b>
              <small>Browse the full archive</small>
            </span>
            <ArrowUpRight size={16} aria-hidden="true" />
          </Link>
        </aside>
      </div>

      <p className="page-note">
        Records are compared by stable ID. “Removed” means a record is in the earlier copy but not the later one, which can also happen when it leaves a rolling feed window.
      </p>
    </div>
  );
}
