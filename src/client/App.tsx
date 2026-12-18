import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Archive,
  CheckCircle2,
  Clock,
  History,
  Info,
  LayoutDashboard,
  RadioTower,
  RefreshCw,
  X,
} from 'lucide-react';
import type { CheckAllResult, OverviewData } from '../shared';
import type { Notify, ToastTone } from './types';
import {
  api,
  formatClock,
  formatCountdown,
  formatDateLong,
  navigate,
  useNow,
  useRoute,
} from './lib';
import { Link } from './components/Link';
import { BrandMark } from './components/SourceGlyph';
import { Overview } from './pages/Overview';
import { Sources } from './pages/Sources';
import { SourceDetail } from './pages/SourceDetail';
import { Changes } from './pages/Changes';
import { Compare } from './pages/Compare';
import { Archive as ArchivePage } from './pages/Archive';

interface ToastItem {
  id: number;
  tone: ToastTone;
  title: string;
  detail?: string;
}

const NAV_ITEMS = [
  { key: 'overview', to: '/', label: 'Overview', icon: LayoutDashboard },
  { key: 'sources', to: '/sources', label: 'Sources', icon: RadioTower },
  { key: 'changes', to: '/changes', label: 'Change log', icon: History },
  { key: 'archive', to: '/archive', label: 'Archive', icon: Archive },
];

function sectionFor(path: string): string {
  if (path === '/') return 'Overview';
  if (path === '/sources') return 'Sources';
  if (path.startsWith('/sources/')) return 'Source detail';
  if (path === '/changes') return 'Change log';
  if (path === '/compare') return 'Compare versions';
  if (path === '/archive') return 'Archive';
  return 'Not found';
}

function SweepCountdown({ nextSweepAt, sweeping }: { nextSweepAt: string | null; sweeping: boolean }) {
  const now = useNow(1000);
  if (sweeping) return <b>in progress</b>;
  if (!nextSweepAt) return <b>—</b>;
  const remaining = new Date(nextSweepAt).getTime() - now.getTime();
  return <b>{formatCountdown(remaining)}</b>;
}

export function App() {
  const route = useRoute();
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [overviewError, setOverviewError] = useState('');
  const [tick, setTick] = useState(0);
  const [sweeping, setSweeping] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const requestId = useRef(0);
  const toastId = useRef(0);
  const now = useNow(30_000);

  const loadOverview = useCallback(async (silent = false) => {
    const id = ++requestId.current;
    if (!silent) setOverviewLoading(true);
    try {
      const data = await api<OverviewData>('/api/overview');
      if (id !== requestId.current) return;
      setOverview(data);
      setOverviewError('');
    } catch (err: any) {
      if (id !== requestId.current) return;
      if (!silent || !overview) setOverviewError(err?.message || 'Could not reach the server.');
    } finally {
      if (id === requestId.current && !silent) setOverviewLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void loadOverview(false);
    const timer = window.setInterval(() => void loadOverview(true), 30_000);
    return () => window.clearInterval(timer);
  }, [loadOverview]);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, [route.path]);

  const dismissToast = useCallback((id: number) => {
    setToasts((list) => list.filter((toast) => toast.id !== id));
  }, []);

  const notify = useCallback<Notify>(
    (tone, title, detail) => {
      const id = ++toastId.current;
      setToasts((list) => [...list.slice(-2), { id, tone, title, detail }]);
      window.setTimeout(() => dismissToast(id), tone === 'error' ? 7500 : 5500);
    },
    [dismissToast],
  );

  const onChanged = useCallback(() => {
    setTick((value) => value + 1);
    void loadOverview(true);
  }, [loadOverview]);

  const handleSweep = useCallback(async () => {
    if (sweeping) return;
    setSweeping(true);
    try {
      const result = await api<CheckAllResult>('/api/sources/check-all', { method: 'POST' });
      const parts: string[] = [];
      if (result.changed > 0) parts.push(`${result.changed} changed`);
      if (result.unchanged > 0) parts.push(`${result.unchanged} unchanged`);
      if (result.errors > 0) parts.push(`${result.errors} failed`);
      const summary = parts.join(', ') || 'No sources checked';
      if (result.errors > 0 && result.changed === 0) {
        const failed = result.results.filter((item) => item.result === 'error');
        notify('error', 'Some sources could not be checked.', `${summary}. ${failed[0]?.message ?? ''}`.trim());
      } else if (result.changed > 0) {
        notify('info', 'Sweep complete. New changes are on the record.', `${summary}.`);
      } else {
        notify('success', 'Sweep complete. Nothing changed.', `${summary}.`);
      }
      onChanged();
    } catch (err: any) {
      notify('error', 'The sweep could not run.', err?.message || 'Try again.');
    } finally {
      setSweeping(false);
    }
  }, [notify, onChanged, sweeping]);

  let activeKey = '';
  if (route.path === '/') activeKey = 'overview';
  else if (route.path === '/sources' || route.path.startsWith('/sources/')) activeKey = 'sources';
  else if (route.path === '/changes' || route.path === '/compare') activeKey = 'changes';
  else if (route.path === '/archive') activeKey = 'archive';

  const healthyCount = overview?.sources.filter((source) => source.status === 'live').length ?? 0;
  const errorCount = overview?.sources.filter((source) => source.status === 'error').length ?? 0;
  const allHealthy = Boolean(overview) && errorCount === 0 && healthyCount === overview?.sources.length;

  let page: React.ReactNode;
  if (route.path === '/') {
    page = (
      <Overview
        overview={overview}
        loading={overviewLoading}
        error={overviewError}
        onRetry={() => void loadOverview(false)}
      />
    );
  } else if (route.path === '/sources') {
    page = <Sources tick={tick} onChanged={onChanged} notify={notify} />;
  } else if (route.path.startsWith('/sources/') && route.path.split('/').length === 3) {
    const sourceId = decodeURIComponent(route.path.slice('/sources/'.length));
    page = <SourceDetail key={sourceId} sourceId={sourceId} tick={tick} onChanged={onChanged} notify={notify} />;
  } else if (route.path === '/changes') {
    page = <Changes query={route.query} tick={tick} />;
  } else if (route.path === '/compare') {
    page = <Compare query={route.query} tick={tick} />;
  } else if (route.path === '/archive') {
    page = <ArchivePage tick={tick} />;
  } else {
    page = (
      <div className="page not-found-page">
        <p className="heading-note">404</p>
        <h1>This page is not in the record.</h1>
        <p className="lede">The address may be mistyped, or the page may have moved. Start from the overview or browse the sources.</p>
        <div className="not-found-actions">
          <Link to="/" className="btn btn-primary">
            Go to overview
          </Link>
          <Link to="/sources" className="btn btn-ghost">
            Browse sources
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <Link to="/" className="brand" aria-label="CivicData Observatory home">
          <BrandMark size={40} />
          <span className="brand-text">
            <b>CivicData</b>
            <em>Observatory</em>
          </span>
        </Link>

        <nav className="side-nav" aria-label="Main navigation">
          <p className="nav-label">Explore</p>
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeKey === item.key;
            const badge =
              item.key === 'sources' && overview
                ? overview.totals.sources
                : item.key === 'changes' && overview
                  ? overview.totals.changes
                  : item.key === 'archive' && overview
                    ? overview.totals.snapshots
                    : null;
            return (
              <Link
                key={item.key}
                to={item.to}
                className={`nav-item ${active ? 'is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
              >
                <Icon size={18} strokeWidth={1.8} aria-hidden="true" />
                <span className="nav-item-label">{item.label}</span>
                {badge !== null && <span className="nav-badge">{badge}</span>}
              </Link>
            );
          })}
        </nav>

        <div className="sidebar-spacer" />

        <section className="monitor-card" aria-label="Monitor status">
          <div className="monitor-top">
            <span className={`monitor-orbit ${sweeping ? 'is-sweeping' : ''}`} aria-hidden="true">
              <i />
              <i />
              <b />
            </span>
            <div className="monitor-text">
              <span className="monitor-label">Automatic sweeps</span>
              <b>
                {sweeping
                  ? 'Sweeping all sources…'
                  : !overview
                    ? 'Starting monitor'
                    : allHealthy
                      ? 'All sources responding'
                      : errorCount > 0
                        ? `${errorCount} source${errorCount === 1 ? '' : 's'} need attention`
                        : 'Monitor starting'}
              </b>
            </div>
          </div>
          <div className="monitor-clock">
            <span>{sweeping ? 'Sweep' : 'Next automatic sweep'}</span>
            <SweepCountdown nextSweepAt={overview?.nextSweepAt ?? null} sweeping={sweeping} />
          </div>
          <button type="button" className="btn btn-sweep" onClick={handleSweep} disabled={sweeping}>
            <RefreshCw size={14} className={sweeping ? 'spin' : ''} aria-hidden="true" />
            {sweeping ? 'Checking sources…' : 'Check all sources now'}
          </button>
        </section>

        <p className="sidebar-foot">Public data, kept public. Copies stay on this computer.</p>
      </aside>

      <header className="mobile-header">
        <div className="mobile-top">
          <Link to="/" className="brand" aria-label="CivicData Observatory home">
            <BrandMark size={32} />
            <span className="brand-text">
              <b>CivicData</b>
              <em>Observatory</em>
            </span>
          </Link>
          <button type="button" className="mobile-sweep" onClick={handleSweep} disabled={sweeping}>
            <RefreshCw size={14} className={sweeping ? 'spin' : ''} aria-hidden="true" />
            {sweeping ? 'Sweeping…' : 'Check sources'}
          </button>
        </div>
        <nav className="mobile-nav" aria-label="Main navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeKey === item.key;
            return (
              <Link
                key={item.key}
                to={item.to}
                className={`mobile-nav-item ${active ? 'is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
              >
                <Icon size={16} strokeWidth={1.9} aria-hidden="true" />
                {item.label}
              </Link>
            );
          })}
        </nav>
      </header>

      <div className="app-main">
        <header className="topbar">
          <div className="topbar-left">
            <span className="topbar-crumb">Public record monitor</span>
            <span className="topbar-slash" aria-hidden="true">
              /
            </span>
            <span className="topbar-section">{sectionFor(route.path)}</span>
          </div>
          <div className="topbar-right">
            <span className="topbar-auto">
              <i aria-hidden="true" /> Auto-sweep on
            </span>
            <span className="topbar-date">
              <Clock size={14} aria-hidden="true" />
              {formatDateLong(now)} · {formatClock(now)} UTC
            </span>
          </div>
        </header>
        {page}
      </div>

      <div className="toast-stack" aria-live="polite" aria-atomic="false">
        {toasts.map((toast) => {
          const Icon = toast.tone === 'success' ? CheckCircle2 : toast.tone === 'error' ? AlertCircle : Info;
          return (
            <div className={`toast toast-${toast.tone}`} key={toast.id} role={toast.tone === 'error' ? 'alert' : 'status'}>
              <span className="toast-icon" aria-hidden="true">
                <Icon size={18} />
              </span>
              <div className="toast-text">
                <b>{toast.title}</b>
                {toast.detail && <p>{toast.detail}</p>}
              </div>
              <button type="button" className="toast-close" onClick={() => dismissToast(toast.id)} aria-label="Dismiss notification">
                <X size={15} />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export { navigate };
