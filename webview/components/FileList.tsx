import type { JSX } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import type { FileChange } from '../../src/types';
import { plural, statusLabel } from '../utils';
import { ChevronDownIcon, ChevronRightIcon, CopyIcon, FileIcon, ListIcon, TreeIcon } from './Icons';

const MAX_ROWS = 400;

export interface FileListProps {
  files: FileChange[];
  tree: boolean;
  onTreeChange: (tree: boolean) => void;
  onOpenDiff: (file: FileChange) => void;
  onOpenFile: (path: string) => void;
  onCopyPath: (path: string) => void;
  onMenu: (file: FileChange, x: number, y: number) => void;
}

interface Folder {
  path: string;
  label: string;
  depth: number;
}

type Row = { folder: Folder } | { file: FileChange; label: string; depth: number };

interface TreeNode {
  folders: Map<string, TreeNode>;
  files: FileChange[];
}

/** Folders first, with chains of single folders joined into one row. */
export function treeRows(files: FileChange[], closed: ReadonlySet<string>): Row[] {
  const root: TreeNode = { folders: new Map(), files: [] };
  for (const file of files) {
    let node = root;
    for (const part of file.path.split('/').slice(0, -1)) {
      let next = node.folders.get(part);
      if (!next) node.folders.set(part, (next = { folders: new Map(), files: [] }));
      node = next;
    }
    node.files.push(file);
  }
  const rows: Row[] = [];
  const visit = (node: TreeNode, prefix: string, depth: number) => {
    for (const [name, child] of [...node.folders].sort(([a], [b]) => a.localeCompare(b))) {
      let label = name;
      let current = child;
      while (current.files.length === 0 && current.folders.size === 1) {
        const [[nextName, nextNode]] = current.folders;
        label += `/${nextName}`;
        current = nextNode;
      }
      const path = prefix + label;
      rows.push({ folder: { path, label, depth } });
      if (!closed.has(path)) visit(current, `${path}/`, depth + 1);
    }
    for (const file of node.files) {
      rows.push({ file, label: file.path.slice(file.path.lastIndexOf('/') + 1), depth });
    }
  };
  visit(root, '', 0);
  return rows;
}

/** Arrow keys move between the main buttons of a list whose rows also hold secondary buttons. */
export function moveRowFocus(event: JSX.TargetedKeyboardEvent<HTMLElement>, selector: string): void {
  const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
  if (!step) return;
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(selector));
  const index = rows.indexOf(document.activeElement as HTMLElement);
  if (index === -1) return;
  event.preventDefault();
  event.stopPropagation();
  rows[index + step]?.focus();
}

function Counts({ file }: { file: FileChange }) {
  if (file.binary) return <span className="file-num muted">binary</span>;
  return (
    <span className="file-num">
      {file.additions > 0 && <span className="file-add">+{file.additions}</span>}
      {file.deletions > 0 && <span className="file-del">−{file.deletions}</span>}
    </span>
  );
}

export function FileList({ files, tree, onTreeChange, onOpenDiff, onOpenFile, onCopyPath, onMenu }: FileListProps) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [showAll, setShowAll] = useState(false);
  const rows = useMemo<Row[]>(
    () => (tree ? treeRows(files, closed) : files.map((file) => ({ file, label: file.path, depth: 0 }))),
    [files, tree, closed],
  );
  const visible = showAll ? rows : rows.slice(0, MAX_ROWS);
  const additions = files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = files.reduce((sum, file) => sum + file.deletions, 0);

  const toggleFolder = (path: string) =>
    setClosed((previous) => {
      const next = new Set(previous);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  return (
    <section className="details-files" aria-label="Changed files">
      <div className="section-head">
        <h3>{plural(files.length, 'changed file')}</h3>
        <span className="file-num">
          {additions > 0 && <span className="file-add">+{additions.toLocaleString()}</span>}
          {deletions > 0 && <span className="file-del">−{deletions.toLocaleString()}</span>}
        </span>
        {files.length > 0 && (
          <button
            type="button"
            className="icon-button"
            aria-label={tree ? 'Show as list' : 'Show as tree'}
            title={tree ? 'Show as list' : 'Show as tree'}
            onClick={() => onTreeChange(!tree)}
          >
            {tree ? <ListIcon /> : <TreeIcon />}
          </button>
        )}
      </div>
      {files.length === 0 && <div className="details-note">No file changes</div>}
      <div className="file-list" onKeyDown={(event) => moveRowFocus(event, '.file-main')}>
        {visible.map((row) => {
          if ('folder' in row) {
            const { path, label, depth } = row.folder;
            const open = !closed.has(path);
            return (
              <div key={`folder:${path}`} className="file-row folder" style={{ paddingLeft: 4 + depth * 12 }}>
                <button type="button" className="file-main" aria-expanded={open} onClick={() => toggleFolder(path)}>
                  {open ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
                  <span className="file-path">{label}</span>
                </button>
              </div>
            );
          }
          const { file, label, depth } = row;
          const slash = label.lastIndexOf('/') + 1;
          return (
            <div
              key={`${file.status}:${file.path}`}
              className="file-row"
              style={{ paddingLeft: 4 + depth * 12 }}
              onContextMenu={(event) => {
                event.preventDefault();
                onMenu(file, event.clientX, event.clientY);
              }}
              onKeyDown={(event) => {
                if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return;
                event.preventDefault();
                const box = event.currentTarget.getBoundingClientRect();
                onMenu(file, box.left + 24, box.bottom);
              }}
            >
              <button
                type="button"
                className="file-main"
                onClick={() => onOpenDiff(file)}
                title={`${file.oldPath ? `${file.oldPath} → ` : ''}${file.path}\n${statusLabel(file.status)}. Open diff.`}
              >
                <span className={`file-status ${file.status.toLowerCase()}`} aria-label={statusLabel(file.status)}>
                  {file.status}
                </span>
                <span className="file-path">
                  {/* The name comes first when space is short, so only the folder is cut. */}
                  <span className="file-name">{label.slice(slash)}</span>
                  {(file.oldPath || slash > 0) && (
                    <span className="file-dir">{file.oldPath ? `was ${file.oldPath}` : label.slice(0, slash - 1)}</span>
                  )}
                </span>
                <Counts file={file} />
              </button>
              <span className="file-actions">
                {file.status !== 'D' && (
                  <button
                    type="button"
                    className="icon-button"
                    tabIndex={-1}
                    aria-label={`Open ${file.path}`}
                    title="Open file"
                    onClick={() => onOpenFile(file.path)}
                  >
                    <FileIcon size={13} />
                  </button>
                )}
                <button
                  type="button"
                  className="icon-button"
                  tabIndex={-1}
                  aria-label={`Copy path of ${file.path}`}
                  title="Copy path"
                  onClick={() => onCopyPath(file.path)}
                >
                  <CopyIcon />
                </button>
              </span>
            </div>
          );
        })}
      </div>
      {rows.length > visible.length && (
        <button type="button" className="link-button" onClick={() => setShowAll(true)}>
          Show all {rows.length.toLocaleString()} rows
        </button>
      )}
    </section>
  );
}
