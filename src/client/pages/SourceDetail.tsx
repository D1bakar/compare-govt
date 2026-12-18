import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  Bell,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Eye,
  FileCheck2,
  Pause,
  Play,
  RefreshCw,
  Search,
  Send,
  Settings2,
  Trash2,
} from 'lucide-react';
import type {
  AlertChannel,
  AlertDelivery,
  AlertRule,
  CheckResult,
  NormalizedRecord,
  PaginatedRecordsResult,
  Severity,
  SourceDetail as SourceDetailData,
} from '../../shared';
import type { Notify } from '../types';
import {
  api,
  compareUrl,
  formatBytes,
  formatDateTime,
  intervalLabel,
  navigate,
  prettyValue,
  shortHash,
  sourceStatus,
  timeAgo,
} from '../lib';
import { Link } from '../components/Link';
import { SourceGlyph } from '../components/SourceGlyph';
import { ActivityBars } from '../components/Charts';
import { Counts } from '../components/Counts';
import { ChangeRow } from '../components/ChangeCard';
import { SnapshotDrawer } from '../components/SnapshotDrawer';
import { SourceConfigModal } from '../components/SourceConfigModal';
import { ErrorPanel, PageLoading } from '../components/Feedback';

interface SourceDetailProps {
  sourceId: string;
  tick: number;
  onChanged: () => void;
  notify: Notify;
}

const EXCLUDED_COLUMNS = /(^|_)(url|pdf|html)$|^(id|title)$/i;
const RECORDS_PAGE_SIZE = 20;

export function SourceDetail({ sourceId, tick, onChanged, notify }: SourceDetailProps) {
  const [detail, setDetail] = useState<SourceDetailData | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [togglingPause, setTogglingPause] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [inspectId, setInspectId] = useState<number | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  // Server-paginated records state
  const [recordQuery, setRecordQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [recordsPage, setRecordsPage] = useState(1);
  const [pagedRecords, setPagedRecords] = useState<PaginatedRecordsResult | null>(null);
  const [recordsLoading, setRecordsLoading] = useState(false);

  // Alerts state
  const [alerts, setAlerts] = useState<AlertRule[]>([]);
  const [deliveries, setDeliveries] = useState<AlertDelivery[]>([]);
  const [alertChannel, setAlertChannel] = useState<AlertChannel>('log');
  const [alertTarget, setAlertTarget] = useState('');
  const [alertSeverity, setAlertSeverity] = useState<Severity>('low');
  const [ignoreRemovedOnly, setIgnoreRemovedOnly] = useState(false);
  const [alertBusy, setAlertBusy] = useState(false);
  const [alertError, setAlertError] = useState('');

  const loadAlerts = useCallback(async () => {
    try {
      const [rules, logs] = await Promise.all([
        api<AlertRule[]>(`/api/alerts?source=${encodeURIComponent(sourceId)}`),
        api<AlertDelivery[]>(`/api/alerts/deliveries?source=${encodeURIComponent(sourceId)}&limit=8`),
      ]);
      setAlerts(rules);
      setDeliveries(logs);
    } catch {
      // Non-fatal
    }
  }, [sourceId]);

  useEffect(() => {
    let alive = true;
    setError('');
    setLoading(true);
    api<SourceDetailData>(`/api/sources/${encodeURIComponent(sourceId)}`)
      .then((data) => {
        if (!alive) return;
        setDetail(data);
        setRecordQuery('');
        setDebouncedQuery('');
        setRecordsPage(1);
        setConfirmDelete(false);
      })
      .catch((err: Error) => {
        if (alive) {
          setError(err.message);
          setDetail(null);
        }
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    void loadAlerts();
    return () => {
      alive = false;
    };
  }, [sourceId, tick, reloadKey, loadAlerts]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(recordQuery.trim());
      setRecordsPage(1);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [recordQuery]);

  useEffect(() => {
    if (!detail) return;
    let alive = true;
    setRecordsLoading(true);
    const params = new URLSearchParams({
      page: String(recordsPage),
      limit: String(RECORDS_PAGE_SIZE),
    });
    if (debouncedQuery) params.set('q', debouncedQuery);
    api<PaginatedRecordsResult>(`/api/sources/${encodeURIComponent(sourceId)}/records?${params.toString()}`)
      .then((res) => {
        if (alive) setPagedRecords(res);
      })
      .catch(() => {
        // Keep fallback records
      })
      .finally(() => {
        if (alive) setRecordsLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [sourceId, detail, recordsPage, debouncedQuery]);

  const activeRecords: NormalizedRecord[] = useMemo(() => {
    if (pagedRecords) return pagedRecords.records;
    return detail?.latestRecords.slice(0, RECORDS_PAGE_SIZE) ?? [];
  }, [pagedRecords, detail]);

  const fieldColumns = useMemo(() => {
    const sample = activeRecords.slice(0, 8);
    if (sample.length === 0) return [];
    const keys = Object.keys(sample[0].fields);
    return keys
      .filter((key) => !EXCLUDED_COLUMNS.test(key) && !/(_url|^url)$/i.test(key))
      .map((key) => {
        const values = sample.map((record) => record.fields[key] ?? '').filter(Boolean);
        const avg = values.length ? values.reduce((sum, value) => sum + value.length, 0) / values.length : 999;
        return { key, avg };
      })
      .filter((item) => item.avg <= 90)
      .slice(0, 4)
      .map((item) => item.key);
  }, [activeRecords]);

  const runCheck = async () => {
    if (checking || !detail) return;
    setChecking(true);
    try {
      const result = await api<CheckResult>(`/api/sources/${encodeURIComponent(sourceId)}/check`, { method: 'POST' });
      if (result.result === 'changed') {
        notify('info', 'Change detected.', result.message);
      } else if (result.result === 'error') {
        notify('error', 'The check failed.', result.message);
      } else if (result.result === 'skipped') {
        notify('info', 'A check is already running.', result.message);
      } else {
        notify('success', 'No changes found.', result.message);
      }
      onChanged();
    } catch (err: any) {
      notify('error', 'The check failed.', err?.message || 'Try again.');
    } finally {
      setChecking(false);
    }
  };

  const togglePause = async () => {
    if (!detail || togglingPause) return;
    setTogglingPause(true);
    try {
      const nextPaused = !detail.source.paused;
      await api(`/api/sources/${encodeURIComponent(sourceId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ paused: nextPaused }),
      });
      notify('info', nextPaused ? 'Source paused.' : 'Source resumed.', nextPaused ? 'Automatic sweeps are paused for this source.' : 'Automatic sweeps are active again.');
      onChanged();
    } catch (err: any) {
      notify('error', 'Could not update source.', err?.message || 'Try again.');
    } finally {
      setTogglingPause(false);
    }
  };

  const handleDelete = async () => {
    if (!detail || deleting) return;
    setDeleting(true);
    try {
      await api(`/api/sources/${encodeURIComponent(sourceId)}`, { method: 'DELETE' });
      notify('info', 'Source deleted.', `${detail.source.name} and its saved copies were removed.`);
      onChanged();
      navigate('/sources');
    } catch (err: any) {
      notify('error', 'Could not delete source.', err?.message || 'Try again.');
      setDeleting(false);
      setConfirmDelete(false);
    }
  };

  const handleCreateAlert = async (event: FormEvent) => {
    event.preventDefault();
    if (alertBusy) return;
    setAlertError('');
    if (alertChannel === 'webhook' && !alertTarget.trim()) {
      setAlertError('Enter a public http(s) webhook URL.');
      return;
    }
    setAlertBusy(true);
    try {
      await api('/api/alerts', {
        method: 'POST',
        body: JSON.stringify({
          sourceId,
          channel: alertChannel,
          target: alertChannel === 'webhook' ? alertTarget.trim() : 'Local alert inbox',
          minSeverity: alertSeverity,
          notifyOnSchema: true,
          ignoreRemovedOnly,
        }),
      });
      setAlertTarget('');
      notify('success', 'Watch alert added.', 'You will be notified when matching changes are recorded.');
      await loadAlerts();
      onChanged();
    } catch (err: any) {
      setAlertError(err?.message || 'Could not add alert.');
    } finally {
      setAlertBusy(false);
    }
  };

  const toggleAlertRule = async (rule: AlertRule) => {
    try {
      await api(`/api/alerts/${rule.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !rule.enabled }),
      });
      await loadAlerts();
      onChanged();
    } catch (err: any) {
      notify('error', 'Could not update alert.', err?.message || 'Try again.');
    }
  };

  const testAlertRule = async (rule: AlertRule) => {
    try {
      const delivery = await api<AlertDelivery>(`/api/alerts/${rule.id}/test`, { method: 'POST' });
      if (delivery.status === 'sent') {
        notify('success', 'Test alert delivered.', delivery.summary);
      } else {
        notify('error', 'Test alert failed.', delivery.error || 'Delivery failed.');
      }
      await loadAlerts();
    } catch (err: any) {
      notify('error', 'Test alert failed.', err?.message || 'Try again.');
    }
  };

  const removeAlertRule = async (rule: AlertRule) => {
    try {
      await api(`/api/alerts/${rule.id}`, { method: 'DELETE' });
      notify('info', 'Alert removed.');
      await loadAlerts();
      onChanged();
    } catch (err: any) {
      notify('error', 'Could not remove alert.', err?.message || 'Try again.');
    }
  };

  if (loading && !detail) return <PageLoading label="Opening the source…" />;
  if (error && !detail) {
    return (
      <div className="page">
        <Link to="/sources" className="back-link">
          <ArrowLeft size={14} /> All sources
        </Link>
        <ErrorPanel message={error} onRetry={() => setReloadKey((k) => k + 1)} />
      </div>
    );
  }
  if (!detail) return null;

  const { source, snapshots, changes } = detail;
  const latest = snapshots[0] ?? null;
  const latestFmt = (latest?.rawFormat || 'json').toUpperCase();
  const status = sourceStatus(source);
  const canCompare = snapshots.length > 1 && latest?.prevSnapshotId;
  const compareLatestUrl = canCompare
    ? compareUrl({ source: source.id, from: latest!.prevSnapshotId!, to: latest!.id })
    : null;

  const totalFiltered = pagedRecords ? pagedRecords.filtered : detail.latestTotalRecords;
  const totalAll = pagedRecords ? pagedRecords.total : detail.latestTotalRecords;
  const totalPages = Math.max(1, Math.ceil(totalFiltered / RECORDS_PAGE_SIZE));

  return (
    <div className="page source-detail-page">
      <Link to="/sources" className="back-link">
        <ArrowLeft size={14} /> All sources
      </Link>

      <header className="source-hero">
        <div className="source-hero-main">
          <SourceGlyph glyph={source.glyph} color={source.color} size="lg" />
          <div className="source-hero-text">
            <div className="source-tags">
              <span className={`status-pill status-${status.key}`}>
                <i aria-hidden="true" />
                {status.label}
              </span>
              <span className="meta-chip">{source.category}</span>
              <span className="meta-chip">{source.jurisdiction}</span>
              {source.license && <span className="meta-chip">{source.license}</span>}
              {latest && <span className="meta-chip">{latestFmt}</span>}
            </div>
            <h1>{source.name}</h1>
            <p className="source-agency">{source.agency}</p>
            <p className="lede">{source.description}</p>
          </div>
        </div>
        <div className="source-hero-actions">
          <a href={source.homepage} target="_blank" rel="noreferrer" className="btn btn-ghost">
            <ExternalLink size={15} /> Official site
          </a>
          <button type="button" className="btn btn-ghost" onClick={() => setEditOpen(true)}>
            <Settings2 size={15} /> Edit
          </button>
          <button type="button" className="btn btn-ghost" onClick={togglePause} disabled={togglingPause}>
            {source.paused ? <Play size={15} /> : <Pause size={15} />}
            {source.paused ? 'Resume' : 'Pause'}
          </button>
          <button type="button" className="btn btn-ghost" onClick={runCheck} disabled={checking}>
            <RefreshCw size={15} className={checking ? 'spin' : ''} /> {checking ? 'Checking…' : 'Check now'}
          </button>
          {compareLatestUrl ? (
            <Link to={compareLatestUrl} className="btn btn-primary">
              <ArrowLeftRight size={15} /> Compare versions
            </Link>
          ) : (
            <button type="button" className="btn btn-primary" disabled title="Two saved versions are needed to compare">
              <ArrowLeftRight size={15} /> Compare versions
            </button>
          )}
          {!source.builtin &&
            (!confirmDelete ? (
              <button
                type="button"
                className="btn btn-ghost danger-btn"
                onClick={() => setConfirmDelete(true)}
                title="Delete this custom source"
              >
                <Trash2 size={15} /> Delete
              </button>
            ) : (
              <div className="inline-confirm">
                <button type="button" className="btn btn-danger btn-sm" onClick={handleDelete} disabled={deleting}>
                  {deleting ? 'Deleting…' : 'Confirm delete'}
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmDelete(false)} disabled={deleting}>
                  Cancel
                </button>
              </div>
            ))}
        </div>
      </header>

      {source.status === 'error' && (
        <div className="error-banner" role="alert">
          <div>
            <strong>The latest check failed.</strong>
            <p>
              {source.lastError || 'The source did not answer.'} The earlier copies are still safe. Next try {timeAgo(source.nextCheckAt)}.
            </p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={runCheck} disabled={checking}>
            <RefreshCw size={14} className={checking ? 'spin' : ''} /> Try again
          </button>
        </div>
      )}

      <div className="stat-strip panel" role="list" aria-label="Source summary">
        <div className="stat-cell" role="listitem">
          <span>Records in latest copy</span>
          <b>{source.recordCount.toLocaleString('en-US')}</b>
          <small>{latest ? `Version ${latest.version}` : 'No copy yet'}</small>
        </div>
        <div className="stat-cell" role="listitem">
          <span>Versions saved</span>
          <b>{snapshots.length}</b>
          <small>{Math.max(0, snapshots.length - 1)} changed cop{snapshots.length - 1 === 1 ? 'y' : 'ies'}</small>
        </div>
        <div className="stat-cell" role="listitem">
          <span>Changes detected</span>
          <b>{source.changeCount}</b>
          <small>{source.count30d} in the last 30 days</small>
        </div>
        <div className="stat-cell" role="listitem">
          <span>Last changed</span>
          <b className="stat-text">{source.lastChangedAt ? timeAgo(source.lastChangedAt) : 'None yet'}</b>
          <small>{source.lastChangedAt ? formatDateTime(source.lastChangedAt) : 'Baseline only'}</small>
        </div>
        <div className="stat-cell" role="listitem">
          <span>Sweep schedule</span>
          <b className="stat-text">{source.paused ? 'Paused' : intervalLabel(source.intervalMinutes)}</b>
          <small>
            {source.paused ? 'Resume to restart checks' : `Next check ${source.nextCheckAt ? timeAgo(source.nextCheckAt) : 'soon'}`}
          </small>
        </div>
      </div>

      <div className="detail-top-grid">
        <section className="panel detail-activity" aria-labelledby="source-activity-title">
          <div className="section-head">
            <div>
              <h2 id="source-activity-title">Change activity</h2>
              <p>Record changes per day over the last 14 days. Select a day to open it in the change log.</p>
            </div>
          </div>
          <ActivityBars
            days={source.changeDays}
            variant="compact"
            onSelect={(day) => navigate(`/changes?source=${encodeURIComponent(source.id)}&day=${day}`)}
          />
        </section>

        <aside className="panel latest-copy" aria-labelledby="latest-copy-title">
          <div className="section-head">
            <div>
              <h2 id="latest-copy-title">Latest copy</h2>
              <p>{latest ? `Saved as version ${latest.version}` : 'Nothing saved yet'}</p>
            </div>
            {latest && (
              <span className={`tag ${latest.kind === 'backfill' ? 'tag-backfill' : 'tag-live'}`}>
                {latest.kind === 'backfill' ? 'Backfilled' : 'Live capture'}
              </span>
            )}
          </div>
          {latest ? (
            <>
              <dl className="copy-facts">
                <div>
                  <dt>Captured</dt>
                  <dd>{formatDateTime(latest.capturedAt)}</dd>
                </div>
                <div>
                  <dt>Records &amp; columns</dt>
                  <dd>
                    {latest.recordCount.toLocaleString('en-US')} rows
                    {latest.columns.length > 0 ? ` · ${latest.columns.length} fields` : ''}
                  </dd>
                </div>
                <div>
                  <dt>Stored response</dt>
                  <dd>
                    {formatBytes(latest.rawBytes)} ({latestFmt}
                    {latest.httpStatus ? ` · HTTP ${latest.httpStatus}` : ''})
                  </dd>
                </div>
                <div>
                  <dt>Records SHA-256</dt>
                  <dd>
                    <code title={latest.contentHash}>{shortHash(latest.contentHash)}</code>
                  </dd>
                </div>
                {latest.rawHash && (
                  <div>
                    <dt>Raw file SHA-256</dt>
                    <dd>
                      <code title={latest.rawHash}>{shortHash(latest.rawHash)}</code>
                    </dd>
                  </div>
                )}
              </dl>
              {latest.note && <p className="copy-note">{latest.note}</p>}
              <div className="copy-actions">
                <button type="button" className="btn btn-dark btn-sm" onClick={() => setInspectId(latest.id)}>
                  <Eye size={14} /> Inspect copy
                </button>
                <a className="btn btn-ghost btn-sm" href={`/api/snapshots/${latest.id}/download`}>
                  <Download size={14} /> Raw {latestFmt}
                </a>
                <a className="btn btn-ghost btn-sm" href={`/api/snapshots/${latest.id}/manifest?download=1`}>
                  <FileCheck2 size={14} /> Manifest
                </a>
              </div>
            </>
          ) : (
            <p className="cell-sub">Run “Check now” to save the first copy of this source.</p>
          )}
        </aside>
      </div>

      <section className="panel" aria-labelledby="version-history-title">
        <div className="section-head">
          <div>
            <h2 id="version-history-title">Version history</h2>
            <p>Every distinct copy saved for this source, newest first. Identical sweeps do not create a new version.</p>
          </div>
        </div>
        {snapshots.length === 0 ? (
          <div className="empty-inline-box">
            <h3>No copies yet.</h3>
            <p>Use “Check now” to fetch the source and save its first copy.</p>
          </div>
        ) : (
          <div className="table-scroll">
            <table className="data-table versions-table">
              <thead>
                <tr>
                  <th>Version</th>
                  <th>Captured (UTC)</th>
                  <th>Records</th>
                  <th>Changes in this version</th>
                  <th>Method</th>
                  <th className="align-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {snapshots.map((snapshot) => {
                  const fmt = (snapshot.rawFormat || 'json').toUpperCase();
                  return (
                    <tr key={snapshot.id}>
                      <td>
                        <span className="ver-chip">v{snapshot.version}</span>
                      </td>
                      <td>
                        <span className="cell-strong">{formatDateTime(snapshot.capturedAt)}</span>
                        <span className="cell-sub block">{timeAgo(snapshot.capturedAt)}</span>
                      </td>
                      <td>{snapshot.recordCount.toLocaleString('en-US')}</td>
                      <td>
                        {snapshot.prevSnapshotId ? (
                          <Counts size="sm" added={snapshot.added} modified={snapshot.modified} removed={snapshot.removed} />
                        ) : (
                          <span className="cell-sub">Baseline copy</span>
                        )}
                      </td>
                      <td>
                        <span className={`tag ${snapshot.kind === 'backfill' ? 'tag-backfill' : 'tag-live'}`} title={snapshot.note ?? undefined}>
                          {snapshot.kind === 'backfill' ? 'Backfilled' : 'Live capture'}
                        </span>
                      </td>
                      <td>
                        <div className="table-actions">
                          <button type="button" className="btn btn-ghost btn-xs" onClick={() => setInspectId(snapshot.id)}>
                            <Eye size={13} /> View
                          </button>
                          {snapshot.prevSnapshotId && (
                            <Link
                              to={compareUrl({ source: source.id, from: snapshot.prevSnapshotId, to: snapshot.id })}
                              className="btn btn-ghost btn-xs"
                            >
                              <ArrowLeftRight size={13} /> Compare
                            </Link>
                          )}
                          <a
                            className="icon-btn icon-btn-sm"
                            href={`/api/snapshots/${snapshot.id}/download`}
                            title={`Download raw ${fmt} for version ${snapshot.version}`}
                            aria-label={`Download raw ${fmt} for version ${snapshot.version}`}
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
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel" aria-labelledby="source-changes-title">
        <div className="section-head">
          <div>
            <h2 id="source-changes-title">Changes in this source</h2>
            <p>{changes.length > 0 ? `${changes.length} saved comparison${changes.length === 1 ? '' : 's'}, newest first.` : 'No changes detected yet.'}</p>
          </div>
          {changes.length > 0 && (
            <Link to={`/changes?source=${encodeURIComponent(source.id)}`} className="text-link">
              Open in change log
            </Link>
          )}
        </div>
        {changes.length === 0 ? (
          <div className="empty-inline-box">
            <h3>The baseline has no changes yet.</h3>
            <p>When a later sweep differs, the comparison will be saved and listed here.</p>
          </div>
        ) : (
          <div className="change-rows">
            {changes.slice(0, 6).map((change) => (
              <ChangeRow key={change.id} change={change} />
            ))}
          </div>
        )}
      </section>

      <section className="panel alerts-panel" aria-labelledby="source-alerts-title">
        <div className="section-head">
          <div>
            <h2 id="source-alerts-title">Watch &amp; alerts</h2>
            <p>Send a webhook POST or log an alert inbox event whenever a sweep detects changes in this dataset.</p>
          </div>
        </div>

        <div className="alerts-body">
          <form className="alert-form" onSubmit={handleCreateAlert}>
            <div className="alert-form-row">
              <div className="select-wrap select-wrap-compact">
                <select
                  value={alertChannel}
                  onChange={(event) => setAlertChannel(event.target.value as AlertChannel)}
                  aria-label="Alert channel"
                >
                  <option value="log">Local alert inbox</option>
                  <option value="webhook">Webhook URL (HTTP POST)</option>
                </select>
              </div>
              {alertChannel === 'webhook' && (
                <input
                  type="url"
                  className="alert-target-input"
                  value={alertTarget}
                  onChange={(event) => setAlertTarget(event.target.value)}
                  placeholder="https://hooks.example.org/civicdata"
                  aria-label="Webhook URL"
                />
              )}
              <div className="select-wrap select-wrap-compact">
                <select
                  value={alertSeverity}
                  onChange={(event) => setAlertSeverity(event.target.value as Severity)}
                  aria-label="Minimum severity"
                >
                  <option value="low">Any change</option>
                  <option value="medium">Removals or edits</option>
                  <option value="high">Modified fields only</option>
                </select>
              </div>
              <button type="submit" className="btn btn-primary btn-sm" disabled={alertBusy}>
                <Bell size={14} /> {alertBusy ? 'Adding…' : 'Add watch'}
              </button>
            </div>
            <label className="alert-checkbox">
              <input
                type="checkbox"
                checked={ignoreRemovedOnly}
                onChange={(event) => setIgnoreRemovedOnly(event.target.checked)}
              />
              <span>Ignore removed-only sweeps (recommended for rolling window feeds)</span>
            </label>
            {alertError && (
              <div className="inline-error" role="alert">
                <p>{alertError}</p>
              </div>
            )}
          </form>

          {alerts.length > 0 && (
            <div className="alert-rules-list">
              {alerts.map((rule) => (
                <div className="alert-rule-card" key={rule.id}>
                  <div className="alert-rule-info">
                    <div className="alert-rule-head">
                      <span className={`tag ${rule.enabled ? 'tag-live' : 'tag-backfill'}`}>
                        {rule.enabled ? 'Active' : 'Disabled'}
                      </span>
                      <strong>{rule.channel === 'webhook' ? 'Webhook' : 'Local inbox'}</strong>
                      <code className="alert-target-code">{rule.target}</code>
                    </div>
                    <p className="cell-sub">
                      Min severity: {rule.minSeverity}
                      {rule.ignoreRemovedOnly ? ' · Ignores removed-only sweeps' : ''}
                      {rule.lastTriggeredAt ? ` · Last sent ${timeAgo(rule.lastTriggeredAt)} (${rule.lastStatus})` : ''}
                      {rule.lastError ? ` · Error: ${rule.lastError}` : ''}
                    </p>
                  </div>
                  <div className="alert-rule-actions">
                    <button type="button" className="btn btn-ghost btn-xs" onClick={() => void testAlertRule(rule)}>
                      <Send size={12} /> Test
                    </button>
                    <button type="button" className="btn btn-ghost btn-xs" onClick={() => void toggleAlertRule(rule)}>
                      {rule.enabled ? 'Disable' : 'Enable'}
                    </button>
                    <button type="button" className="icon-btn icon-btn-sm" onClick={() => void removeAlertRule(rule)} aria-label="Delete alert rule">
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {deliveries.length > 0 && (
            <div className="delivery-list">
              <p className="delivery-title">Recent alert deliveries</p>
              {deliveries.slice(0, 5).map((item) => (
                <div className="delivery-row" key={item.id}>
                  <span className={`tag ${item.status === 'sent' ? 'tag-live' : 'tag-error'}`}>
                    {item.status === 'sent' ? (item.httpStatus ? `HTTP ${item.httpStatus}` : 'Logged') : 'Failed'}
                  </span>
                  <span className="delivery-summary">{item.summary}</span>
                  <span className="cell-sub">{timeAgo(item.deliveredAt)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      <section className="panel records-panel" aria-labelledby="latest-records-title">
        <div className="section-head records-head">
          <div>
            <h2 id="latest-records-title">Inside the latest copy</h2>
            <p>
              {latest ? `${latest.recordCount.toLocaleString('en-US')} records in v${latest.version}.` : 'No saved copy yet.'} Search titles, IDs and fields.
            </p>
          </div>
          {totalAll > 0 && (
            <div className="search-box search-box-sm">
              <Search size={15} aria-hidden="true" />
              <input
                type="search"
                value={recordQuery}
                onChange={(event) => setRecordQuery(event.target.value)}
                placeholder={`Search ${totalAll.toLocaleString('en-US')} records`}
                aria-label="Search records in the latest copy"
              />
            </div>
          )}
        </div>

        {totalAll === 0 ? (
          <div className="empty-inline-box">
            <h3>No records to show.</h3>
            <p>Once a copy is saved, its records appear here.</p>
          </div>
        ) : activeRecords.length === 0 && !recordsLoading ? (
          <div className="empty-inline-box">
            <h3>No records match “{recordQuery}”.</h3>
            <button type="button" className="text-button" onClick={() => setRecordQuery('')}>
              Clear search
            </button>
          </div>
        ) : (
          <>
            <div className="table-scroll">
              <table className="data-table records-table">
                <thead>
                  <tr>
                    <th>Record</th>
                    <th>ID</th>
                    {fieldColumns.map((column) => (
                      <th key={column}>{column.replace(/_/g, ' ')}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {activeRecords.map((record) => (
                    <tr key={record.id}>
                      <td className="record-title-cell">{record.title}</td>
                      <td>
                        <code className="id-chip">{record.id}</code>
                      </td>
                      {fieldColumns.map((column) => (
                        <td key={column} className="record-field-cell">
                          {prettyValue(record.fields[column] ?? '—')}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="records-foot">
              <span>
                Page {recordsPage} of {totalPages} · {totalFiltered.toLocaleString('en-US')} matching record{totalFiltered === 1 ? '' : 's'}
                {recordsLoading ? ' (loading…)' : ''}
              </span>
              {totalPages > 1 && (
                <div className="pagination-controls">
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    disabled={recordsPage <= 1 || recordsLoading}
                    onClick={() => setRecordsPage((p) => Math.max(1, p - 1))}
                  >
                    <ChevronLeft size={14} /> Prev
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    disabled={recordsPage >= totalPages || recordsLoading}
                    onClick={() => setRecordsPage((p) => Math.min(totalPages, p + 1))}
                  >
                    Next <ChevronRight size={14} />
                  </button>
                </div>
              )}
              <span className="records-foot-spacer" />
              <span className="cell-sub">
                {source.ignoredFields.length > 0
                  ? `Ignored fields: ${source.ignoredFields.join(', ')}`
                  : 'The normalized view, kept beside the raw response.'}
              </span>
            </div>
          </>
        )}
      </section>

      <p className="page-note">
        Source URL checked on every sweep: <code className="url-code">{source.url}</code>
      </p>

      {inspectId !== null && <SnapshotDrawer snapshotId={inspectId} onClose={() => setInspectId(null)} />}
      {editOpen && (
        <SourceConfigModal
          mode="edit"
          initialSource={source}
          onClose={() => setEditOpen(false)}
          onSaved={(_id, name) => {
            setEditOpen(false);
            notify('success', `${name} settings updated.`);
            onChanged();
          }}
        />
      )}
    </div>
  );
}
