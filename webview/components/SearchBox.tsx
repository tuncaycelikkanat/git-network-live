import type { ComponentChildren, RefObject } from 'preact';
import { ChevronDownIcon, ChevronUpIcon, CloseIcon, FilterIcon, SearchIcon } from './Icons';

export interface SearchBoxProps {
  inputRef: RefObject<HTMLInputElement>;
  value: string;
  onChange: (value: string) => void;
  matchCount: number;
  /** Position of the current match, from 0; -1 when there is none. */
  activeIndex: number;
  /** Older commits are still being searched, so the count can grow. */
  pending: boolean;
  onStep: (direction: 1 | -1) => void;
  onlyMatches: boolean;
  /** Why the toggle has no effect in this view. */
  onlyMatchesDisabled?: string;
  onOnlyMatchesChange: (onlyMatches: boolean) => void;
  /** Filters at the end of the field. */
  children?: ComponentChildren;
}

export function SearchBox({
  inputRef,
  value,
  onChange,
  matchCount,
  activeIndex,
  pending,
  onStep,
  onlyMatches,
  onlyMatchesDisabled,
  onOnlyMatchesChange,
  children,
}: SearchBoxProps) {
  const searching = value.trim().length > 0;
  const total = `${matchCount.toLocaleString()}${pending ? '+' : ''}`;
  const count = matchCount > 0 ? `${activeIndex + 1} of ${total}` : pending ? 'Searching' : 'No matches';

  return (
    <div className="search-box" role="search">
      <SearchIcon className="search-icon" />
      <input
        ref={inputRef}
        className="search-input"
        type="text"
        maxLength={200}
        aria-label="Search commits"
        value={value}
        placeholder="Search commits"
        title="Search messages, authors, refs and SHAs (/ or Ctrl+F)"
        spellcheck={false}
        onInput={(event) => onChange(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            onStep(event.shiftKey ? -1 : 1);
          } else if (event.key === 'Escape') {
            event.stopPropagation();
            if (value) onChange('');
            else event.currentTarget.blur();
          }
        }}
      />
      {searching && (
        <>
          <span className="search-count" role="status">
            {count}
          </span>
          <button
            type="button"
            className="icon-button"
            aria-label="Previous match"
            title="Previous match (Shift+Enter)"
            disabled={matchCount === 0}
            onClick={() => onStep(-1)}
          >
            <ChevronUpIcon />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Next match"
            title="Next match (Enter or F3)"
            disabled={matchCount === 0}
            onClick={() => onStep(1)}
          >
            <ChevronDownIcon />
          </button>
          <button
            type="button"
            className={`icon-button only-matches ${onlyMatches && !onlyMatchesDisabled ? 'active' : ''}`}
            aria-label="Only matches"
            aria-pressed={onlyMatches}
            title={onlyMatchesDisabled ?? 'Only matches: hide other commits in the list'}
            disabled={Boolean(onlyMatchesDisabled)}
            onClick={() => onOnlyMatchesChange(!onlyMatches)}
          >
            <FilterIcon />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Clear search"
            title="Clear search (Esc)"
            onClick={() => {
              onChange('');
              inputRef.current?.focus();
            }}
          >
            <CloseIcon />
          </button>
        </>
      )}
      {children && (
        <div className="search-filters" role="group" aria-label="Filters">
          {children}
        </div>
      )}
    </div>
  );
}
