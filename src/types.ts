import type { Finding } from './findings';

export const BUILTIN_THEME_IDS = [
  'github-dark',
  'github-light',
  'tokyo-night',
  'catppuccin-mocha',
  'nord',
  'dracula',
  'gruvbox-dark',
  'solarized-light',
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
  | { type: 'findings'; findings: Finding[]; suppressed: string[] }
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
  | { type: 'checkout'; ref: string }
  | { type: 'createBranch'; name?: string; startSha: string }
  | { type: 'merge'; branch: string }
  | { type: 'cherryPick'; sha: string }
  | { type: 'exportSvg'; filename: string; svg: string }
  | { type: 'exportPng'; filename: string; png: string }
  | { type: 'suppressFinding'; id: string }
  | { type: 'unsuppressFinding'; id: string };

const SHA_RE = /^[0-9a-f]{7,64}$/i;
const FINDING_ID_RE = /^f-[0-9a-f]{6,16}$/i;
const MAX_EXPORT_PAYLOAD_CHARS = 25_000_000;

const isSafeStr = (v: unknown, maxLen: number): v is string =>
  typeof v === 'string' && v.length <= maxLen && !v.includes('\0');
const isNonEmptyStr = (v: unknown, maxLen: number): v is string => isSafeStr(v, maxLen) && v.trim().length > 0;
const isSha = (v: unknown): v is string => isNonEmptyStr(v, 64) && SHA_RE.test(v);

export function isWebviewToHost(value: unknown): value is WebviewToHost {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const msg = value as Record<string, unknown>;
  switch (msg.type) {
    case 'ready':
    case 'loadMore':
    case 'refresh':
    case 'fetch':
    case 'toggleFullscreen':
      return true;
    case 'setTheme':
      return typeof msg.theme === 'string' && VALID_THEME_SET.has(msg.theme);
    case 'loadCommitFiles':
      return isNonEmptyStr(msg.sha, 128);
    case 'cherryPick':
      return isSha(msg.sha);
    case 'loadCompareFiles':
      return isNonEmptyStr(msg.a, 128) && isNonEmptyStr(msg.b, 128);
    case 'openDiff':
      return (
        (msg.a === '' || isSha(msg.a)) &&
        (msg.b === '' || isSha(msg.b)) &&
        isNonEmptyStr(msg.path, 4096) &&
        isSafeStr(msg.title, 512) &&
        (msg.oldPath === undefined || isNonEmptyStr(msg.oldPath, 4096))
      );
    case 'checkout':
      return isNonEmptyStr(msg.ref, 512);
    case 'createBranch':
      return isSha(msg.startSha) && (msg.name === undefined || isSafeStr(msg.name, 256));
    case 'merge':
      return isNonEmptyStr(msg.branch, 512);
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
