export interface Author {
  /** Stable identity key (email or generated name key). */
  key: string;
  name: string;
  email: string;
  color: string;
  colorLight: string;
  commitCount: number;
}

export interface Commit {
  sha: string;
  parents: string[];
  authorKey: string;
  authorName: string;
  authorEmail: string;
  authorColor: string;
  authorColorLight: string;
  date: number;
  subject: string;
  message: string;
  /** Short display refs: branches, remote branches and tags. */
  refs: string[];
  refKinds?: Record<string, 'local' | 'remote' | 'tag'>;
  isMerge: boolean;
}

export interface FileChange {
  path: string;
  oldPath?: string;
  status: 'A' | 'M' | 'D' | 'R' | 'C';
  additions: number;
  deletions: number;
  binary: boolean;
}

export interface RepoData {
  repoName: string;
  headSha: string | null;
  branch: string | null;
  commits: Commit[];
  totalCommits: number;
  loadedCommits: number;
  hasMore: boolean;
}

export interface ViewState {
  scrollTop: number;
  scrollLeft: number;
  zoom: number;
  selectedSha: string | null;
  compareA: string | null;
  compareB: string | null;
}

export interface Viewport {
  x: number;
  y: number;
  k: number;
}

export type HostToWebview =
  | {
      type: 'init';
      data: RepoData;
      config: ExtensionSettings;
      viewState: ViewState;
    }
  | {
      type: 'update';
      data: RepoData;
      config: ExtensionSettings;
      /** True when commits were appended by a load-more request. */
      appended: boolean;
    }
  | { type: 'commitFiles'; sha: string; files: FileChange[] }
  | { type: 'compareFiles'; a: string; b: string; files: FileChange[] }
  | { type: 'toast'; message: string; level: 'info' | 'warn' | 'error' }
  | { type: 'exportSaved'; message: string }
  | { type: 'exportError'; message: string }
  | { type: 'error'; message: string };

export interface ExtensionSettings {
  initialCommits: number;
  loadMoreStep: number;
  autoFetchIntervalSeconds: number;
  showRemoteRefs: boolean;
  dedupeTrackingRefs: boolean;
  autoOpen: boolean;
  theme: 'auto' | 'github-dark' | 'github-light' | 'dark' | 'light';
  authorColors: Record<string, string>;
  authorAliases: Record<string, string>;
}

export type WebviewToHost =
  | { type: 'ready' }
  | { type: 'loadMore' }
  | { type: 'refresh' }
  | { type: 'fetch' }
  | { type: 'toggleFullscreen' }
  | { type: 'select'; sha: string }
  | { type: 'clearSelection' }
  | { type: 'compare'; sha: string }
  | { type: 'loadCommitFiles'; sha: string }
  | { type: 'loadCompareFiles'; a: string; b: string }
  | { type: 'openDiff'; a: string; b: string; path: string; oldPath?: string; title: string }
  | { type: 'checkout'; ref: string }
  | { type: 'createBranch'; name?: string; startSha: string }
  | { type: 'merge'; branch: string }
  | { type: 'cherryPick'; sha: string }
  | { type: 'exportSvg'; filename: string; svg: string }
  | { type: 'exportPng'; filename: string; png: string };
