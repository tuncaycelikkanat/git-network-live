import { plural } from '../utils';

export interface StatusLineProps {
  shown: number;
  loaded: number;
  total: number;
  filtered: boolean;
  onClearFilters: () => void;
  markedSha: string | null;
  onClearMark: () => void;
  search: {
    pending: boolean;
    failed: boolean;
    truncated: boolean;
    olderMatches: number;
  } | null;
  /** Set when older matches cannot be seen in the current view. */
  onShowInList: (() => void) | null;
}

function searchText({ pending, failed, truncated, olderMatches }: NonNullable<StatusLineProps['search']>): string {
  if (pending) return 'Searching older commits…';
  if (failed) return 'Could not search older commits. Only loaded commits were searched.';
  if (olderMatches === 0) return 'No matches in older commits';
  return `${plural(olderMatches, 'older match', 'older matches')}${truncated ? ' (more exist)' : ''}`;
}

export function StatusLine(props: StatusLineProps) {
  const { shown, loaded, total, filtered, markedSha, search } = props;
  const counts =
    loaded < total ? `${loaded.toLocaleString()} of ${plural(total, 'commit')} loaded` : plural(total, 'commit');
  return (
    <footer className="status-line">
      {markedSha ? (
        <span className="compare-hint" role="status">
          <span className="sha">{markedSha.slice(0, 8)}</span> is marked. Ctrl+click or press Space on another commit to
          compare.{' '}
          <button type="button" className="link-button inline" onClick={props.onClearMark}>
            Clear
          </button>
        </span>
      ) : (
        <span className="status-counts">
          {filtered && (
            <>
              {shown.toLocaleString()} shown{' '}
              <button type="button" className="link-button inline" onClick={props.onClearFilters}>
                Clear filters
              </button>
              {' · '}
            </>
          )}
          {counts}
        </span>
      )}
      {search && (
        <span className="search-status" role="status">
          {searchText(search)}
          {props.onShowInList && !search.pending && search.olderMatches > 0 && (
            <>
              {' '}
              <button type="button" className="link-button inline" onClick={props.onShowInList}>
                Show in list
              </button>
            </>
          )}
        </span>
      )}
    </footer>
  );
}
