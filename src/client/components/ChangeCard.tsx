import { useState } from 'react';
import { Link } from './Link';
import { ArrowRight, ArrowUpRight } from 'lucide-react';
import type { ChangeEvent } from '../../shared';
import { compareUrl, formatDate, formatShortDateTime, timeAgo } from '../lib';
import { SourceGlyph } from './SourceGlyph';
import { Counts } from './Counts';
import { DiffItemCard, SchemaChangesBanner } from './Diff';

function toneFor(change: ChangeEvent): 'modified' | 'added' | 'removed' | 'mixed' {
  if (change.modified > 0) return 'modified';
  if (change.added > 0 && change.removed > 0) return 'mixed';
  if (change.removed > 0) return 'removed';
  return 'added';
}

export function ChangeRow({ change }: { change: ChangeEvent }) {
  const lead = change.items[0];
  return (
    <Link
      to={compareUrl({ source: change.sourceId, from: change.fromSnapshotId, to: change.toSnapshotId })}
      className="change-row"
      aria-label={`${change.sourceName}: ${change.headline}. Open comparison.`}
    >
      <span className={`change-row-rail rail-${toneFor(change)}`} aria-hidden="true" />
      <span className="change-row-main">
        <span className="change-row-meta">
          <span className="change-source">
            <SourceGlyph glyph={change.sourceGlyph} color={change.sourceColor} size="xs" />
            {change.sourceName}
          </span>
          <span className="change-version">
            v{change.fromVersion} → v{change.toVersion}
          </span>
          {change.backfilled && <span className="tag tag-backfill">Backfilled</span>}
          <span className="change-when" title={formatShortDateTime(change.detectedAt)}>
            {timeAgo(change.detectedAt)}
          </span>
        </span>
        <span className="change-row-title">{lead ? lead.title : 'Records changed'}</span>
        <span className="change-row-foot">
          <Counts size="sm" added={change.added} modified={change.modified} removed={change.removed} />
          <span className="change-row-open">
            Open comparison <ArrowUpRight size={13} />
          </span>
        </span>
      </span>
    </Link>
  );
}

export function ChangeCard({ change }: { change: ChangeEvent }) {
  const [showAll, setShowAll] = useState(false);
  const hasMore = change.items.length > 2;
  const visibleItems = showAll ? change.items : change.items.slice(0, 2);
  return (
    <article className={`change-card panel change-tone-${toneFor(change)}`}>
      <header className="change-card-head">
        <div className="change-card-origin">
          <SourceGlyph glyph={change.sourceGlyph} color={change.sourceColor} size="sm" />
          <div className="change-card-source">
            <span className="origin-name">{change.sourceName}</span>
            <span className="origin-sub">{change.sourceCategory}</span>
          </div>
          <span className="version-jump" title={`Version ${change.fromVersion} compared with version ${change.toVersion}`}>
            v{change.fromVersion} <ArrowRight size={12} aria-hidden="true" /> v{change.toVersion}
          </span>
        </div>
        <div className="change-card-when">
          <span className="change-when-abs" title="Time assigned to this change, UTC">
            {formatShortDateTime(change.detectedAt)}
          </span>
          <span className="change-when-rel">{timeAgo(change.detectedAt)}</span>
        </div>
      </header>

      <div className="change-card-summary">
        <div className="change-summary-left">
          <Counts added={change.added} modified={change.modified} removed={change.removed} size="md" />
          <p className="change-summary-context">
            v{change.fromVersion} compared with v{change.toVersion}
            {change.backfilled
              ? ' · reconstructed from the publisher’s archive queries'
              : ` · live capture on ${formatDate(change.detectedAt)}`}
          </p>
        </div>
        <Link
          to={compareUrl({ source: change.sourceId, from: change.fromSnapshotId, to: change.toSnapshotId })}
          className="btn btn-ghost btn-sm"
        >
          Open comparison <ArrowUpRight size={14} />
        </Link>
      </div>

      <SchemaChangesBanner schemaChanges={change.schemaChanges} />

      {change.items.length > 0 ? (
        <div className="change-card-items">
          {visibleItems.map((item) => (
            <DiffItemCard key={`${item.type}-${item.id}`} item={item} compact={!showAll} />
          ))}
        </div>
      ) : (
        <p className="change-card-empty">No record-level details were stored for this event.</p>
      )}

      {hasMore && (
        <button type="button" className="show-more-link" onClick={() => setShowAll((value) => !value)}>
          {showAll ? 'Show fewer records' : `Show all ${change.items.length} changed records`}
        </button>
      )}
    </article>
  );
}
