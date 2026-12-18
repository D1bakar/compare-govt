import { formatNumber } from '../lib';

interface CountsProps {
  added: number;
  modified: number;
  removed: number;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

export function Counts({ added, modified, removed, size = 'md', className = '' }: CountsProps) {
  const empty = added + modified + removed === 0;
  return (
    <span className={`counts counts-${size} ${className}`}>
      {empty && <span className="count-empty">No record changes</span>}
      {added > 0 && (
        <span className="count-pill count-add">
          <i aria-hidden="true">+</i>
          {formatNumber(added)} added
        </span>
      )}
      {modified > 0 && (
        <span className="count-pill count-mod">
          <i aria-hidden="true">~</i>
          {formatNumber(modified)} updated
        </span>
      )}
      {removed > 0 && (
        <span className="count-pill count-del">
          <i aria-hidden="true">−</i>
          {formatNumber(removed)} removed
        </span>
      )}
    </span>
  );
}
