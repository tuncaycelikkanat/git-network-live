import { useState } from 'preact/hooks';
import type { AuthorOption, RefOption } from './Toolbar';
import { CalendarIcon, GitBranchIcon, PersonIcon, SearchIcon } from './Icons';
import { Popover } from './Popover';

const MAX_OPTIONS = 300;

interface CheckOption {
  key: string;
  label: string;
  note?: string;
  color?: string;
  group?: string;
}

interface CheckListProps {
  what: string;
  options: CheckOption[];
  selected: string[];
  onChange: (selected: string[]) => void;
  onHighlight?: (key: string | null) => void;
}

function CheckList({ what, options, selected, onChange, onHighlight }: CheckListProps) {
  const [text, setText] = useState('');
  const needle = text.trim().toLowerCase();
  const chosen = new Set(selected);
  const found = needle ? options.filter((option) => option.label.toLowerCase().includes(needle)) : options;
  const visible = found.slice(0, MAX_OPTIONS);

  return (
    <>
      <div className="popover-search">
        <SearchIcon />
        <input
          data-autofocus
          type="text"
          value={text}
          placeholder={`Find ${what}`}
          aria-label={`Find ${what}`}
          spellcheck={false}
          onInput={(event) => setText(event.currentTarget.value)}
        />
        <button type="button" className="link-button" disabled={selected.length === 0} onClick={() => onChange([])}>
          Clear
        </button>
      </div>
      <div className="popover-list" role="group" aria-label={what} onMouseLeave={() => onHighlight?.(null)}>
        {visible.map((option, index) => (
          <div key={option.key} role="presentation">
            {option.group && option.group !== visible[index - 1]?.group && (
              <div className="popover-label">{option.group}</div>
            )}
            <label className="popover-item check" onMouseEnter={() => onHighlight?.(option.key)}>
              <input
                type="checkbox"
                data-menu-item
                checked={chosen.has(option.key)}
                onChange={() =>
                  onChange(
                    chosen.has(option.key) ? selected.filter((key) => key !== option.key) : [...selected, option.key],
                  )
                }
              />
              {option.color && <span className="mini-dot" style={{ background: option.color }} />}
              <span className="popover-text" title={option.label}>
                {option.label}
              </span>
              {option.note && <span className="muted">{option.note}</span>}
            </label>
          </div>
        ))}
        {visible.length === 0 && <div className="details-note">Nothing found</div>}
        {found.length > visible.length && (
          <div className="details-note">{found.length - visible.length} more. Type to narrow the list.</div>
        )}
      </div>
    </>
  );
}

const GROUPS = { local: 'Branches', remote: 'Remote branches', tag: 'Tags' } as const;

const badge = (count: number) => count > 0 && <span className="count-badge">{count}</span>;

export function BranchFilter({
  refs,
  selected,
  onChange,
}: {
  refs: RefOption[];
  selected: string[];
  onChange: (branches: string[]) => void;
}) {
  const known = new Set(refs.map((ref) => ref.name));
  // A saved choice can point to a branch that is gone; keep it listed so it can be cleared.
  const missing = selected
    .filter((name) => !known.has(name))
    .map((name) => ({ key: name, label: name, group: 'Not loaded' }));
  return (
    <Popover
      label="Filter by branch"
      menu={false}
      buttonClass={selected.length > 0 ? 'active' : ''}
      panelClass="filter-popover"
      button={
        <>
          <GitBranchIcon />
          <span className="wide-label">Branch</span>
          {badge(selected.length)}
        </>
      }
    >
      {() => (
        <CheckList
          what="branches"
          options={[...missing, ...refs.map((ref) => ({ key: ref.name, label: ref.name, group: GROUPS[ref.kind] }))]}
          selected={selected}
          onChange={onChange}
        />
      )}
    </Popover>
  );
}

export function AuthorFilter({
  authors,
  selected,
  onChange,
  onHighlight,
}: {
  authors: AuthorOption[];
  selected: string[];
  onChange: (authors: string[]) => void;
  onHighlight: (author: string | null) => void;
}) {
  return (
    <Popover
      label="Filter by author"
      menu={false}
      buttonClass={selected.length > 0 ? 'active' : ''}
      panelClass="filter-popover"
      button={
        <>
          <PersonIcon />
          <span className="wide-label">Author</span>
          {badge(selected.length)}
        </>
      }
    >
      {() => (
        <CheckList
          what="authors"
          options={authors.map((author) => ({
            key: author.key,
            label: author.name,
            color: author.color,
            note: author.count.toLocaleString(),
          }))}
          selected={selected}
          onChange={onChange}
          onHighlight={onHighlight}
        />
      )}
    </Popover>
  );
}

export function DateFilter({
  from,
  to,
  onChange,
}: {
  from: string;
  to: string;
  onChange: (dates: { dateFrom: string; dateTo: string }) => void;
}) {
  return (
    <Popover
      label="Filter by date"
      menu={false}
      buttonClass={from || to ? 'active' : ''}
      panelClass="date-popover"
      button={
        <>
          <CalendarIcon />
          <span className="wide-label">Date</span>
        </>
      }
    >
      {() => (
        <>
          <label className="date-field">
            <span>From</span>
            <input
              data-autofocus
              type="date"
              value={from}
              max={to || undefined}
              onChange={(event) => onChange({ dateFrom: event.currentTarget.value, dateTo: to })}
            />
          </label>
          <label className="date-field">
            <span>To</span>
            <input
              type="date"
              value={to}
              min={from || undefined}
              onChange={(event) => onChange({ dateFrom: from, dateTo: event.currentTarget.value })}
            />
          </label>
          <button
            type="button"
            className="link-button"
            disabled={!from && !to}
            onClick={() => onChange({ dateFrom: '', dateTo: '' })}
          >
            Clear
          </button>
        </>
      )}
    </Popover>
  );
}
