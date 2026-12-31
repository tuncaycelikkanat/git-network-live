import type { Finding } from './findings';

export const BUILTIN_THEME_IDS = [
  'github-dark',
  'github-light',
  'dracula',
  'strawberry-milk',
  'cherry-night',
  'high-contrast',
] as const;

export type BuiltinThemeId = (typeof BUILTIN_THEME_IDS)[number];
export type ThemePreference = 'auto' | BuiltinThemeId;
export type HostThemeKind = 'dark' | 'light' | 'high-contrast' | 'high-contrast-light';

export const VALID_THEME_PREFERENCES: readonly ThemePreference[] = ['auto', ...BUILTIN_THEME_IDS] as const;
const VALID_THEME_SET = new Set<string>(VALID_THEME_PREFERENCES);

export interface Author {
  /** Stable identity key (email or generated name key). */
  key: string;
  name: string;
  email: string;
  color: string;
  colorLight: string;
  commitCount: number;
}

/** Lines a commit added and deleted. */
export type LineCounts = [added: number, deleted: number];

export interface Commit {
  sha: string;
  parents: string[];
  authorKey: string;
  authorName: string;
  authorEmail: string;
  /** The author as findings name them, when that is not the name and address above. */
  identity?: string;
  authorColor: string;
  authorColorLight: string;
  date: number;
  subject: string;
  message: string;
  /** Short display refs: branches, remote branches and tags. */
  refs: string[];
  refKinds?: Record<string, 'local' | 'remote' | 'tag'>;
  /** Remote branches left out of `refs` because a local branch of the same name is here too. */
  syncedRemotes?: string[];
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

export interface Viewport {
  x: number;
  y: number;
  k: number;
}

/** A ref as the user saw it. The host re-checks the SHA before changing anything. */
export interface RefTarget {
  name: string;
  kind: 'local' | 'remote' | 'tag';
  sha: string;
}

/** What the user asked for. The host resolves options, confirms, and runs it. */
export type GitAction =
  | { kind: 'checkoutRef' | 'merge' | 'rebaseOnto'; ref: RefTarget }
  | { kind: 'renameBranch' | 'deleteBranch' | 'deleteRemoteBranch' | 'deleteTag' | 'pushTag'; ref: RefTarget }
  | { kind: 'checkoutCommit' | 'createBranch' | 'createTag' | 'revert' | 'reset' | 'addWorktree'; sha: string }
  | { kind: 'cherryPick'; shas: string[] }
  | { kind: 'push'; ref?: RefTarget }
  | { kind: 'pull' | 'stashPush' }
  /** Review and delete local branches that are merged, squash-merged, or whose upstream is gone. */
  | { kind: 'cleanupBranches' }
  /** Reverse the last action run from this panel, when that is still safe. */
  | { kind: 'undo' }
  | { kind: 'stashApply' | 'stashPop' | 'stashDrop' | 'stashBranch'; sha: string }
  | { kind: 'openWorktree' | 'removeWorktree'; path: string }
  | { kind: 'continueOperation' | 'skipOperation' | 'abortOperation' };

export interface ChangedPath {
  path: string;
  oldPath?: string;
  state: 'staged' | 'unstaged' | 'untracked' | 'conflicted';
}

/** Everything about the working copy that is not a commit. */
export interface WorkingState {
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  counts: { staged: number; unstaged: number; untracked: number; conflicted: number };
  /** Possibly shortened; `counts` holds the totals. */
  files: ChangedPath[];
  operation: { kind: 'none' | 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'bisect'; progress?: string };
  stashes: Array<{ sha: string; index: number; message: string; baseSha: string; date: number }>;
  worktrees: Array<{ path: string; branch: string | null; sha: string; current: boolean; main: boolean }>;
  remotes: string[];
  /** Web page of the main remote, derived locally from its URL. Null when unknown. */
  webUrl: string | null;
  /** Describes what Undo would reverse, or null when there is nothing to undo. */
  undoLabel: string | null;
  /** Changes with every action that can be undone. */
  undoId: number | null;
}

export interface BranchForecast {
  status: 'clean' | 'conflict' | 'unknown';
  files: string[];
  reason?: string;
}

export interface RepoChoice {
  root: string;
  name: string;
}

export type HostToWebview =
  | { type: 'working'; state: WorkingState }
  /** Predicted result of merging each local branch into `base`. Keys are branch names. */
  | { type: 'forecast'; base: string; results: Record<string, BranchForecast> }
  /** Changed lines of each commit. Commits that could not be counted are missing. */
  | { type: 'commitSizes'; sizes: Record<string, LineCounts>; /** The last request was dropped. */ interrupted?: true }
  | { type: 'repos'; repos: RepoChoice[]; current: string }
  | { type: 'loadError'; message: string }
  | {
      type: 'init';
      data: RepoData;
      config: ExtensionSettings;
      /** What the webview last sent with `saveView`, for a panel that has no state of its own. */
      savedView?: string;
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
  | {
      type: 'findings';
      findings: Finding[];
      suppressed: string[];
      deepScanned?: boolean;
      deepScanning?: boolean;
      deepSkipped?: string[];
      /** Tips of the branches that the findings name, which can be older than the loaded commits. */
      branchTips?: Record<string, string>;
    }
  | { type: 'searchResults'; query: string; commits: Commit[]; truncated: boolean; failed?: boolean }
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
  theme: ThemePreference | 'dark' | 'light';
  hostThemeKind?: HostThemeKind;
  authorColors: Record<string, string>;
  authorAliases: Record<string, string>;
}

export type WebviewToHost =
  | { type: 'ready' }
  | { type: 'loadMore' }
  | { type: 'refresh' }
  | { type: 'fetch' }
  | { type: 'toggleFullscreen' }
  | { type: 'setTheme'; theme: ThemePreference }
  | { type: 'loadCommitFiles'; sha: string }
  | { type: 'loadCompareFiles'; a: string; b: string }
  | { type: 'openDiff'; a: string; b: string; path: string; oldPath?: string; title: string }
  | { type: 'exportSvg'; filename: string; svg: string }
  | { type: 'exportPng'; filename: string; png: string }
  | { type: 'suppressFinding'; id: string }
  | { type: 'unsuppressFinding'; id: string }
  | { type: 'runDeepScan' }
  | { type: 'searchHistory'; query: string; branches?: string[] }
  | { type: 'action'; action: GitAction }
  | { type: 'requestForecast' }
  | { type: 'requestSizes'; shas: string[] }
  | { type: 'selectRepo'; root: string }
  | { type: 'openChange'; path: string; state: ChangedPath['state'] }
  | { type: 'openScm' }
  /** Open the working-tree version of a file. */
  | { type: 'openFile'; path: string }
  /** Open a file that a finding names. Where it is not in the working tree, show it as of `sha` or the default branch. */
  | { type: 'openFound'; path: string; line?: number; sha?: string }
  /** Open a page under `webUrl`: a commit, an issue mentioned in a message, or a new pull request for a branch. */
  | { type: 'openWeb'; page: 'commit' | 'issue' | 'pullRequest'; value: string }
  | { type: 'saveView'; view: string }
  | { type: 'showLog' };

/** Commits per `requestSizes` message: their ids have to fit on a Windows command line. */
export const MAX_SIZE_REQUEST = 300;

const SHA_RE = /^[0-9a-f]{7,64}$/i;
const FINDING_ID_RE = /^f-[0-9a-f]{6,16}$/i;
const MAX_EXPORT_PAYLOAD_CHARS = 25_000_000;

const isSafeStr = (v: unknown, maxLen: number): v is string =>
  typeof v === 'string' && v.length <= maxLen && !v.includes('\0');
const isNonEmptyStr = (v: unknown, maxLen: number): v is string => isSafeStr(v, maxLen) && v.trim().length > 0;
const isSha = (v: unknown): v is string => isNonEmptyStr(v, 64) && SHA_RE.test(v);

const CHANGE_STATES = new Set<unknown>(['staged', 'unstaged', 'untracked', 'conflicted']);

function isRefTarget(value: unknown): value is RefTarget {
  if (!value || typeof value !== 'object') return false;
  const ref = value as Record<string, unknown>;
  return (
    isNonEmptyStr(ref.name, 512) &&
    (ref.kind === 'local' || ref.kind === 'remote' || ref.kind === 'tag') &&
    isSha(ref.sha)
  );
}

function isGitAction(value: unknown): value is GitAction {
  if (!value || typeof value !== 'object') return false;
  const action = value as Record<string, unknown>;
  switch (action.kind) {
    case 'checkoutRef':
    case 'merge':
    case 'rebaseOnto':
    case 'renameBranch':
    case 'deleteBranch':
    case 'deleteRemoteBranch':
    case 'deleteTag':
    case 'pushTag':
      return isRefTarget(action.ref);
    case 'push':
      return action.ref === undefined || isRefTarget(action.ref);
    case 'checkoutCommit':
    case 'createBranch':
    case 'createTag':
    case 'revert':
    case 'reset':
    case 'addWorktree':
    case 'stashApply':
    case 'stashPop':
    case 'stashDrop':
    case 'stashBranch':
      return isSha(action.sha);
    case 'cherryPick':
      return (
        Array.isArray(action.shas) && action.shas.length > 0 && action.shas.length <= 100 && action.shas.every(isSha)
      );
    case 'openWorktree':
    case 'removeWorktree':
      return isNonEmptyStr(action.path, 4096);
    case 'pull':
    case 'stashPush':
    case 'cleanupBranches':
    case 'undo':
    case 'continueOperation':
    case 'skipOperation':
    case 'abortOperation':
      return true;
    default:
      return false;
  }
}

export function isWebviewToHost(value: unknown): value is WebviewToHost {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const msg = value as Record<string, unknown>;
  switch (msg.type) {
    case 'ready':
    case 'loadMore':
    case 'refresh':
    case 'fetch':
    case 'toggleFullscreen':
    case 'runDeepScan':
      return true;
    case 'requestForecast':
    case 'openScm':
    case 'showLog':
      return true;
    case 'requestSizes':
      return (
        Array.isArray(msg.shas) && msg.shas.length > 0 && msg.shas.length <= MAX_SIZE_REQUEST && msg.shas.every(isSha)
      );
    case 'saveView':
      return isNonEmptyStr(msg.view, 4096);
    case 'action':
      return isGitAction(msg.action);
    case 'selectRepo':
      return isNonEmptyStr(msg.root, 4096);
    case 'openFile':
      return isNonEmptyStr(msg.path, 4096);
    case 'openFound':
      return (
        isNonEmptyStr(msg.path, 4096) &&
        (msg.line === undefined || (Number.isSafeInteger(msg.line) && Number(msg.line) > 0)) &&
        (msg.sha === undefined || isSha(msg.sha))
      );
    case 'openWeb':
      return (
        (msg.page === 'commit' && isSha(msg.value)) ||
        (msg.page === 'issue' && isNonEmptyStr(msg.value, 12) && /^\d+$/.test(msg.value)) ||
        (msg.page === 'pullRequest' && isNonEmptyStr(msg.value, 512))
      );
    case 'openChange':
      return isNonEmptyStr(msg.path, 4096) && CHANGE_STATES.has(msg.state);
    case 'searchHistory':
      return (
        isNonEmptyStr(msg.query, 200) &&
        (msg.branches === undefined ||
          (Array.isArray(msg.branches) &&
            msg.branches.length <= 200 &&
            msg.branches.every((b) => isNonEmptyStr(b, 512))))
      );
    case 'setTheme':
      return typeof msg.theme === 'string' && VALID_THEME_SET.has(msg.theme);
    case 'loadCommitFiles':
      return isSha(msg.sha);
    case 'loadCompareFiles':
      return isSha(msg.a) && isSha(msg.b);
    case 'openDiff':
      return (
        (msg.a === '' || isSha(msg.a)) &&
        (msg.b === '' || isSha(msg.b)) &&
        isNonEmptyStr(msg.path, 4096) &&
        isSafeStr(msg.title, 512) &&
        (msg.oldPath === undefined || isNonEmptyStr(msg.oldPath, 4096))
      );
    case 'exportSvg':
      return isNonEmptyStr(msg.filename, 256) && isNonEmptyStr(msg.svg, MAX_EXPORT_PAYLOAD_CHARS);
    case 'exportPng':
      return isNonEmptyStr(msg.filename, 256) && isNonEmptyStr(msg.png, MAX_EXPORT_PAYLOAD_CHARS);
    case 'suppressFinding':
    case 'unsuppressFinding':
      return isNonEmptyStr(msg.id, 64) && FINDING_ID_RE.test(msg.id);
    default:
      return false;
  }
}
