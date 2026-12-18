import type { CSSProperties } from 'react';
import type { DailyActivity } from '../../shared';
import { formatDayLabel, formatNumber, relativeDay } from '../lib';

interface ActivityBarsProps {
  days: DailyActivity[];
  variant?: 'hero' | 'compact';
  onSelect?: (date: string) => void;
}

function niceMax(max: number): number {
  if (max <= 0) return 1;
  const pow = Math.pow(10, Math.floor(Math.log10(max)));
  const n = max / pow;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return step * pow;
}

export function ActivityBars({ days, variant = 'hero', onSelect }: ActivityBarsProps) {
  const rawMax = Math.max(0, ...days.map((d) => d.added + d.modified + d.removed));
  const top = niceMax(rawMax);
  const mid = top / 2;
  const todayKey = new Date().toISOString().slice(0, 10);

  return (
    <div className={`activity-chart activity-chart-${variant}`}>
      {variant === 'hero' && (
        <div className="chart-y" aria-hidden="true">
          <span>{formatNumber(top)}</span>
          <span>{formatNumber(mid)}</span>
          <span>0</span>
        </div>
      )}
      <div className="chart-main">
        <div className="chart-plot">
          <div className="chart-grid" aria-hidden="true">
            <i />
            <i />
            <i />
          </div>
          <div
            className="chart-cols"
            style={{ '--cols': days.length } as CSSProperties}
            role="group"
            aria-label="Record changes per day over the last 14 days, UTC"
          >
            {days.map((day, index) => {
              const total = day.added + day.modified + day.removed;
              const isToday = day.date === todayKey || index === days.length - 1;
              const showLabel = variant === 'hero' || isToday || (days.length - 1 - index) % 2 === 0;
              const relative = relativeDay(day.date);
              const label = isToday ? 'Today' : day.date.slice(8, 10);
              const aria = `${formatDayLabel(day.date)}: ${day.added} added, ${day.modified} updated, ${day.removed} removed.${
                onSelect ? ' Open this day in the change log.' : ''
              }`;
              return (
                <button
                  type="button"
                  key={day.date}
                  className={`chart-col ${total === 0 ? 'is-empty' : ''} ${isToday ? 'is-today' : ''}`}
                  onClick={() => onSelect?.(day.date)}
                  aria-label={aria}
                  title={`${relative ? `${relative}, ` : ''}${formatDayLabel(day.date)}`}
                >
                  <span className="chart-bar-area">
                    {total > 0 ? (
                      <span className="chart-stack" style={{ height: `${Math.max(4, (total / top) * 100)}%` }}>
                        {day.added > 0 && <i className="seg seg-add" style={{ flexGrow: day.added }} />}
                        {day.modified > 0 && <i className="seg seg-mod" style={{ flexGrow: day.modified }} />}
                        {day.removed > 0 && <i className="seg seg-del" style={{ flexGrow: day.removed }} />}
                      </span>
                    ) : (
                      <span className="chart-zero" aria-hidden="true" />
                    )}
                    {total > 0 && (
                      <span className="chart-tip" role="tooltip">
                        <b>{relative ? `${relative} · ` : ''}{formatDayLabel(day.date)}</b>
                        <span>
                          {day.added} added · {day.modified} updated · {day.removed} removed
                        </span>
                      </span>
                    )}
                  </span>
                  <span className={`chart-daylabel ${isToday ? 'today' : ''}`}>{showLabel ? label : ''}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

export function MiniBars({ days, label = 'Changes per day over the last 14 days' }: { days: DailyActivity[]; label?: string }) {
  const max = Math.max(1, ...days.map((d) => d.added + d.modified + d.removed));
  return (
    <div className="mini-bars" role="img" aria-label={label}>
      {days.map((day) => {
        const total = day.added + day.modified + day.removed;
        const tone = total === 0 ? 'zero' : day.modified > 0 ? 'mod' : day.removed > day.added ? 'del' : 'add';
        return (
          <span
            className="mini-col"
            key={day.date}
            title={`${formatDayLabel(day.date)}: ${day.added} added, ${day.modified} updated, ${day.removed} removed`}
          >
            <i
              className={`mini-bar mini-${tone}`}
              style={{ height: total === 0 ? '3px' : `${Math.max(12, (total / max) * 100)}%` }}
            />
          </span>
        );
      })}
    </div>
  );
}
