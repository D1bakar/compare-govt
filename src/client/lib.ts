import { useCallback, useEffect, useRef, useState } from 'react';

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers: {
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init?.headers ?? {}),
      },
    });
  } catch {
    throw new Error('The server did not answer. Check that it is still running.');
  }
  let data: any = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) {
    throw new Error(data?.error || `Request failed (HTTP ${response.status}).`);
  }
  return data as T;
}

export function navigate(to: string, options: { replace?: boolean } = {}): void {
  if (options.replace) window.history.replaceState({}, '', to);
  else window.history.pushState({}, '', to);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

export interface RouteState {
  path: string;
  query: URLSearchParams;
}

export function useRoute(): RouteState {
  const read = (): RouteState => ({
    path: window.location.pathname.replace(/\/+$/, '') || '/',
    query: new URLSearchParams(window.location.search),
  });
  const [route, setRoute] = useState<RouteState>(read);
  useEffect(() => {
    const onChange = () => setRoute(read());
    window.addEventListener('popstate', onChange);
    return () => window.removeEventListener('popstate', onChange);
  }, []);
  return route;
}

export function useNow(intervalMs = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

export function useOnClickOutside<T extends HTMLElement>(onOutside: () => void, active = true) {
  const ref = useRef<T | null>(null);
  useEffect(() => {
    if (!active) return;
    const handler = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onOutside();
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [onOutside, active]);
  return ref;
}

const intlTime = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'UTC',
});
const intlDate = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
const intlDateLong = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});
const intlWeekdayDate = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: '2-digit',
  month: 'short',
  timeZone: 'UTC',
});
const intlMonthYear = new Intl.DateTimeFormat('en-GB', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

function toDate(value: string | Date): Date {
  return value instanceof Date ? value : new Date(value);
}

export function formatClock(value: string | Date): string {
  return intlTime.format(toDate(value));
}

export function formatDate(value: string | Date): string {
  return intlDate.format(toDate(value));
}

export function formatDateLong(value: string | Date): string {
  return intlDateLong.format(toDate(value));
}

export function formatDateTime(value: string | Date): string {
  const d = toDate(value);
  return `${intlDate.format(d)} · ${intlTime.format(d)} UTC`;
}

export function formatShortDateTime(value: string | Date): string {
  const d = toDate(value);
  return `${intlWeekdayDate.format(d)} · ${intlTime.format(d)} UTC`;
}

export function formatDayLabel(dayKey: string): string {
  return intlDate.format(new Date(`${dayKey}T12:00:00Z`));
}

export function formatDayHeading(dayKey: string, now = new Date()): { relative: string; full: string } {
  return { relative: relativeDay(dayKey, now), full: intlDateLong.format(new Date(`${dayKey}T12:00:00Z`)) };
}

export function relativeDay(dayKey: string, now = new Date()): string {
  const today = now.toISOString().slice(0, 10);
  const yesterday = new Date(now.getTime() - 86400000).toISOString().slice(0, 10);
  if (dayKey === today) return 'Today';
  if (dayKey === yesterday) return 'Yesterday';
  return '';
}

export function timeAgo(value: string | Date | null | undefined, now: Date | number = Date.now()): string {
  if (!value) return 'never';
  const then = toDate(value).getTime();
  const current = typeof now === 'number' ? now : now.getTime();
  const diff = current - then;
  const future = diff < 0;
  const abs = Math.abs(diff);
  const suffix = (text: string) => (future ? `in ${text}` : `${text} ago`);
  if (abs < 45_000) return future ? 'in a moment' : 'just now';
  const minutes = Math.round(abs / 60_000);
  if (minutes < 60) return suffix(`${minutes} min`);
  const hours = Math.round(abs / 3_600_000);
  if (hours < 24) return suffix(`${hours} hr${hours === 1 ? '' : 's'}`);
  const days = Math.round(abs / 86_400_000);
  if (days < 30) return suffix(`${days} day${days === 1 ? '' : 's'}`);
  const months = Math.round(days / 30);
  if (months < 12) return suffix(`${months} mo`);
  return formatDate(value);
}

export function formatCountdown(ms: number): string {
  if (ms <= 0) return 'now';
  const totalSeconds = Math.ceil(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat('en-US').format(value);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function pluralize(count: number, singular: string, plural?: string): string {
  return `${count} ${count === 1 ? singular : plural ?? `${singular}s`}`;
}

export function intervalLabel(minutes: number): string {
  if (minutes < 60) return `Every ${minutes} min`;
  if (minutes === 60) return 'Every hour';
  if (minutes < 1440) return `Every ${minutes / 60} hr${minutes === 120 ? 's' : 's'}`;
  if (minutes === 1440) return 'Every day';
  return `Every ${minutes} min`;
}

const ACRONYMS: Record<string, string> = {
  id: 'ID',
  ids: 'IDs',
  url: 'URL',
  urls: 'URLs',
  pdf: 'PDF',
  html: 'HTML',
  zip: 'ZIP',
  api: 'API',
  fda: 'FDA',
  usgs: 'USGS',
  fei: 'FEI',
  upc: 'UPC',
  utc: 'UTC',
  km: 'km',
  docket: 'Docket',
  gov: 'gov',
};

export function fieldLabel(field: string): string {
  const words = field
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[._\-\s]+/)
    .filter(Boolean);
  if (words.length === 0) return field;
  return words
    .map((word, index) => {
      const lower = word.toLowerCase();
      if (ACRONYMS[lower]) return ACRONYMS[lower];
      return index === 0 ? lower.charAt(0).toUpperCase() + lower.slice(1) : lower;
    })
    .join(' ');
}

export function typeLabel(type: string): string {
  if (type === 'modified') return 'Updated';
  if (type === 'added') return 'Added';
  if (type === 'removed') return 'Removed';
  return type;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z$/;

export function prettyValue(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  if (ISO_DATE.test(value)) {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) {
      const pad = (n: number) => String(n).padStart(2, '0');
      const date = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
      const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
      return `${date} ${time} UTC`;
    }
  }
  return value;
}

export function shortHash(hash: string): string {
  return hash.slice(0, 12);
}

export function compareUrl(params: { source?: string; from: number; to: number }): string {
  const search = new URLSearchParams();
  if (params.source) search.set('source', params.source);
  search.set('from', String(params.from));
  search.set('to', String(params.to));
  return `/compare?${search.toString()}`;
}

export function sourceStatus(source: {
  status: string;
  paused?: boolean;
  /** Full summaries carry the 14-day series; overview refs carry todayChanges. */
  changeDays?: { total: number }[];
  todayChanges?: number;
}): {
  key: 'live' | 'changed' | 'error' | 'pending' | 'paused';
  label: string;
} {
  if (source.paused) return { key: 'paused', label: 'Paused' };
  if (source.status === 'error') return { key: 'error', label: 'Needs attention' };
  if (source.status === 'pending') return { key: 'pending', label: 'Pending first check' };
  const today = source.changeDays
    ? source.changeDays[source.changeDays.length - 1]
    : { total: source.todayChanges ?? 0 };
  if (today && today.total > 0) return { key: 'changed', label: 'Changed today' };
  return { key: 'live', label: 'Live' };
}

export function monthYear(value: string | Date): string {
  return intlMonthYear.format(toDate(value));
}

export { useCallback };
