import type { Commit, ExtensionSettings, FileChange, RepoData, WorkingState } from '../../src/types';

let sequence = 0;

const nextSha = (): string => (sequence += 1).toString(16).padStart(40, '0');

const AUTHORS = {
  kerem: {
    key: 'author:kerem',
    name: 'Kerem Acar',
    email: 'kerem@example.com',
    color: '#58a6ff',
    colorLight: '#0b5cad',
  },
  tuncay: {
    key: 'author:tuncay',
    name: 'Tuncay Çelikkanat',
    email: 'tuncay@example.com',
    color: '#ff7b72',
    colorLight: '#b3261e',
  },
  mehmet: {
    key: 'author:mehmet',
    name: 'Mehmet Emin AYDIN',
    email: 'mehmet@example.com',
    color: '#f778ba',
    colorLight: '#a13468',
  },
  ayse: {
    key: 'author:ayse',
    name: 'Ayşe Ünlü',
    email: 'ayse@example.com',
    color: '#39c5cf',
    colorLight: '#0f6b72',
  },
} as const;

type AuthorKey = keyof typeof AUTHORS;

interface Spec {
  author: AuthorKey;
  parents: number[];
  refs?: string[];
  refKinds?: Record<string, 'local' | 'remote' | 'tag'>;
  subject?: string;
  isMerge?: boolean;
}

const BASE_DATE = 1_700_000_000_000;

const specs: Spec[] = [
  { author: 'kerem', parents: [] },
  { author: 'kerem', parents: [0] },
  { author: 'tuncay', parents: [1] },
  { author: 'mehmet', parents: [2] },
  {
    author: 'kerem',
    parents: [3],
    refs: ['main', 'origin/main'],
    refKinds: { main: 'local', 'origin/main': 'remote' },
  },
  { author: 'ayse', parents: [4] },
  { author: 'tuncay', parents: [5] },
  { author: 'mehmet', parents: [6] },
  { author: 'kerem', parents: [7] },
  { author: 'ayse', parents: [8] },
  { author: 'tuncay', parents: [9], refs: ['v1.0.0'], refKinds: { 'v1.0.0': 'tag' } },
  { author: 'mehmet', parents: [10] },
  { author: 'kerem', parents: [11], refs: ['develop'] },
  { author: 'tuncay', parents: [8] },
  { author: 'ayse', parents: [13] },
  { author: 'kerem', parents: [14] },
  { author: 'tuncay', parents: [15] },
  { author: 'tuncay', parents: [12, 16], subject: 'merge: integrate feature branch', isMerge: true },
  { author: 'mehmet', parents: [17] },
  { author: 'kerem', parents: [18] },
  { author: 'ayse', parents: [19], refs: ['origin/develop'], refKinds: { 'origin/develop': 'remote' } },
  { author: 'tuncay', parents: [20] },
  { author: 'mehmet', parents: [21] },
  { author: 'kerem', parents: [22] },
  { author: 'ayse', parents: [23], refs: ['develop'] },
  { author: 'tuncay', parents: [24] },
  { author: 'kerem', parents: [25] },
  { author: 'mehmet', parents: [26] },
  { author: 'ayse', parents: [27] },
  { author: 'tuncay', parents: [28] },
  { author: 'kerem', parents: [29] },
  { author: 'mehmet', parents: [30] },
  { author: 'ayse', parents: [31] },
  { author: 'tuncay', parents: [32] },
  { author: 'kerem', parents: [33] },
  { author: 'mehmet', parents: [34] },
  { author: 'ayse', parents: [35] },
  { author: 'tuncay', parents: [36] },
  { author: 'kerem', parents: [37] },
  { author: 'mehmet', parents: [38], refs: ['develop'] },
];

const authorOrder: AuthorKey[] = ['kerem', 'tuncay', 'mehmet', 'ayse'];

const filesFor = (index: number): FileChange[] => {
  const files: FileChange[] = [
    {
      path: `src/module_${index}.ts`,
      status: index % 5 === 0 ? 'M' : 'A',
      additions: (index % 7) + 1,
      deletions: index % 3,
      binary: false,
    },
  ];

  if (index % 11 === 0) {
    files.push({ path: `docs/doc_${index}.md`, status: 'M', additions: 3, deletions: 1, binary: false });
  }
  if (index % 17 === 0) {
    files.push({ path: `bin/blob_${index}.bin`, status: 'M', additions: 0, deletions: 0, binary: true });
  }
  if (index === 23) {
    files.push({
      path: 'src/renamed.ts',
      oldPath: 'src/old.ts',
      status: 'R',
      additions: 2,
      deletions: 0,
      binary: false,
    });
  }
  if (index === 0) {
    files.push({ path: '.gitignore', status: 'A', additions: 2, deletions: 0, binary: false });
  }
  if (index === 17) {
    files.push({ path: 'src/feature.ts', status: 'A', additions: 12, deletions: 0, binary: false });
  }

  return files;
};

const shas = specs.map(() => nextSha());

const commits: Commit[] = specs.map((spec, index) => {
  const sha = shas[index];
  const author = AUTHORS[spec.author];
  const parents = spec.parents.map((parentIndex) => shas[parentIndex]);
  const subject =
    spec.subject ??
    (index === 0
      ? 'root: initial commit'
      : index === 37
        ? 'fix: unique-alpha signal'
        : `commit ${index} (${authorOrder[index % authorOrder.length]})`);

  return {
    sha,
    parents,
    authorKey: author.key,
    authorName: author.name,
    authorEmail: author.email,
    authorColor: author.color,
    authorColorLight: author.colorLight,
    date: BASE_DATE + index * 3_600_000,
    subject,
    message: `${subject}\n\nBody ${index}\nWith a few lines.`,
    refs: spec.refs ?? [],
    refKinds: spec.refKinds ?? {},
    isMerge: spec.isMerge ?? parents.length > 1,
  };
});

// The wire type does not include files; keep a separate map for fixtures.
const filesBySha = new Map<string, FileChange[]>();
specs.forEach((_spec, index) => {
  filesBySha.set(shas[index], filesFor(index));
});

const newestFirst = [...commits].reverse();
const initialCommits = newestFirst.slice(0, 20);
const appendedCommits = newestFirst.slice(20);
const headSha = newestFirst[0].sha;

export const config: ExtensionSettings = {
  initialCommits: 20,
  loadMoreStep: 20,
  autoFetchIntervalSeconds: 0,
  showRemoteRefs: true,
  dedupeTrackingRefs: true,
  autoOpen: false,
  theme: 'github-dark',
  authorColors: {},
  authorAliases: {},
};

export function makeWorking(overrides: Partial<WorkingState> = {}): WorkingState {
  return {
    branch: 'develop',
    upstream: 'origin/develop',
    ahead: 0,
    behind: 0,
    counts: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 },
    files: [],
    operation: { kind: 'none' },
    stashes: [],
    worktrees: [],
    remotes: ['origin'],
    webUrl: null,
    undoLabel: null,
    undoId: null,
    ...overrides,
  };
}

export function makeRepoData(
  commits: Commit[],
  loadedCommits: number,
  totalCommits: number,
  hasMore: boolean,
): RepoData {
  return {
    repoName: 'fixture',
    headSha,
    branch: 'develop',
    commits,
    totalCommits,
    loadedCommits,
    hasMore,
  };
}

export const initialData = makeRepoData(initialCommits, initialCommits.length, commits.length, true);
export const appendedData = makeRepoData(appendedCommits, commits.length, commits.length, false);
export const allCommits = newestFirst;
export const filesByCommit = filesBySha;

export function filesForSha(sha: string): FileChange[] {
  return filesBySha.get(sha) ?? [];
}

export function makeAppendedWithDuplicate(): RepoData {
  return {
    ...appendedData,
    commits: [...appendedCommits, initialCommits[0]],
    loadedCommits: commits.length,
    totalCommits: commits.length,
  };
}

export function makeCompareFiles(): FileChange[] {
  return [
    { path: 'src/module_0.ts', status: 'M', additions: 4, deletions: 2, binary: false },
    { path: 'src/new.ts', status: 'A', additions: 9, deletions: 0, binary: false },
    { path: 'src/gone.ts', status: 'D', additions: 0, deletions: 7, binary: false },
  ];
}
