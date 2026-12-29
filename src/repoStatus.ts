import { runGit } from './gitRunner';

export interface StatusFile {
  path: string;
  /** One-letter git status: A, M, D, R, C, T, ? for untracked, or the two-letter code of a conflict. */
  status: string;
  /** Previous path of a rename or copy. */
  oldPath?: string;
}

export interface StatusGroup {
  /** Number of entries, which may exceed `files.length`. */
  total: number;
  files: StatusFile[];
}

export interface WorkingTreeStatus {
  /** Null when HEAD is detached. */
  branch: string | null;
  /** Null before the first commit. */
  headSha: string | null;
  upstream: string | null;
  /** Null without an upstream, or when the upstream branch no longer exists. */
  ahead: number | null;
  behind: number | null;
  staged: StatusGroup;
  unstaged: StatusGroup;
  /** Untracked directories count as one entry with a trailing slash. */
  untracked: StatusGroup;
  conflicted: StatusGroup;
}

export const STATUS_FILE_LIMIT = 500;

/** The rest of a record after `count` space-separated fields; paths may contain spaces. */
function afterFields(record: string, count: number): string {
  let at = 0;
  for (let i = 0; i < count; i += 1) at = record.indexOf(' ', at) + 1;
  return record.slice(at);
}

export function parseStatus(output: string, limit = STATUS_FILE_LIMIT): WorkingTreeStatus {
  const group = (): StatusGroup => ({ total: 0, files: [] });
  const status: WorkingTreeStatus = {
    branch: null,
    headSha: null,
    upstream: null,
    ahead: null,
    behind: null,
    staged: group(),
    unstaged: group(),
    untracked: group(),
    conflicted: group(),
  };
  const add = (target: StatusGroup, path: string, code: string, oldPath?: string) => {
    target.total += 1;
    if (target.files.length < limit) {
      target.files.push(oldPath === undefined ? { path, status: code } : { path, status: code, oldPath });
    }
  };

  const records = output.split('\0');
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    switch (record[0]) {
      case '#': {
        const value = afterFields(record, 2);
        if (record.startsWith('# branch.oid ')) status.headSha = value === '(initial)' ? null : value;
        else if (record.startsWith('# branch.head ')) status.branch = value === '(detached)' ? null : value;
        else if (record.startsWith('# branch.upstream ')) status.upstream = value;
        else if (record.startsWith('# branch.ab ')) {
          const match = /^\+(\d+) -(\d+)$/.exec(value);
          if (match) {
            status.ahead = Number(match[1]);
            status.behind = Number(match[2]);
          }
        }
        break;
      }
      case '1':
      case '2': {
        const renamed = record[0] === '2';
        const path = afterFields(record, renamed ? 9 : 8);
        const oldPath = renamed ? records[++i] : undefined;
        for (const [code, target] of [
          [record[2], status.staged],
          [record[3], status.unstaged],
        ] as const) {
          if (code !== '.') add(target, path, code, /[RC]/.test(code) ? oldPath : undefined);
        }
        break;
      }
      case 'u':
        add(status.conflicted, afterFields(record, 10), record.slice(2, 4));
        break;
      case '?':
        add(status.untracked, record.slice(2), '?');
        break;
    }
  }
  return status;
}

export async function getWorkingTreeStatus(
  repoPath: string,
  options: { limit?: number; signal?: AbortSignal } = {},
): Promise<WorkingTreeStatus> {
  const output = await runGit(
    'read',
    repoPath,
    [
      'status',
      '--porcelain=v2',
      '-z',
      '--branch',
      // Listing every file of an untracked directory is slow in large repositories.
      '--untracked-files=normal',
      // Looking inside submodules is slow and would apply their own git configuration.
      '--ignore-submodules=dirty',
      '--find-renames',
    ],
    { signal: options.signal },
  );
  return parseStatus(output, options.limit);
}
