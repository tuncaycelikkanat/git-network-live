import type { FileChange } from '../../src/types';
import { EMPTY_TREE, shortSha } from '../utils';
import { CommitDetails, type CommitDetailsProps } from './CommitDetails';
import { DockPanel } from './DockPanel';
import { FileList } from './FileList';
import { SwapIcon } from './Icons';
import { SkeletonRows } from './States';
import { WorkingDetails, type WorkingDetailsProps } from './WorkingDetails';

export type DetailsContent =
  | ({ kind: 'commit' } & CommitDetailsProps)
  | { kind: 'compare'; a: string; b: string; subjectOf: (sha: string) => string | undefined; onSwap: () => void }
  | ({ kind: 'working' } & WorkingDetailsProps);

export interface DetailsPanelProps {
  content: DetailsContent;
  files: FileChange[] | null;
  filesError: string | null;
  fileTree: boolean;
  onFileTreeChange: (tree: boolean) => void;
  focusToken: number;
  onClose: () => void;
  onOpenDiff: (a: string, b: string, file: FileChange) => void;
  onOpenFile: (path: string) => void;
  onCopyPath: (path: string) => void;
  onFileMenu: (file: FileChange, openDiff: () => void, x: number, y: number) => void;
}

function CompareInfo({ a, b, subjectOf, onSwap }: Extract<DetailsContent, { kind: 'compare' }>) {
  return (
    <section className="details-info compare-info" aria-label="Compared commits">
      <dl className="details-meta">
        <dt>From</dt>
        <dd>
          <span className="sha">{shortSha(a)}</span> {subjectOf(a)}
        </dd>
        <dt>To</dt>
        <dd>
          <span className="sha">{shortSha(b)}</span> {subjectOf(b)}
        </dd>
      </dl>
      <button type="button" className="btn outline" onClick={onSwap} title="Compare in the other direction">
        <SwapIcon />
        Swap
      </button>
    </section>
  );
}

const TITLES = { commit: 'Commit', compare: 'Compare', working: 'Working copy' } as const;

export function DetailsPanel(props: DetailsPanelProps) {
  const { content, files, filesError } = props;
  const range =
    content.kind === 'commit'
      ? { a: content.commit.parents[0] ?? EMPTY_TREE, b: content.commit.sha }
      : content.kind === 'compare'
        ? { a: content.a, b: content.b }
        : null;

  return (
    <DockPanel title={TITLES[content.kind]} focusToken={props.focusToken} onClose={props.onClose}>
      {content.kind === 'commit' && <CommitDetails {...content} />}
      {content.kind === 'compare' && <CompareInfo {...content} />}
      {content.kind === 'working' && <WorkingDetails {...content} />}
      {range &&
        (filesError ? (
          <div className="details-files details-error" role="alert">
            {filesError}
          </div>
        ) : files ? (
          <FileList
            // Folded folders and "show all" belong to one set of files.
            key={`${range.a}:${range.b}`}
            files={files}
            tree={props.fileTree}
            onTreeChange={props.onFileTreeChange}
            onOpenDiff={(file) => props.onOpenDiff(range.a, range.b, file)}
            onOpenFile={props.onOpenFile}
            onCopyPath={props.onCopyPath}
            onMenu={(file, x, y) => props.onFileMenu(file, () => props.onOpenDiff(range.a, range.b, file), x, y)}
          />
        ) : (
          <div className="details-files">
            <SkeletonRows rows={5} label="Loading changed files" />
          </div>
        ))}
    </DockPanel>
  );
}
