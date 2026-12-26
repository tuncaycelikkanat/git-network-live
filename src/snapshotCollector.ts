import { execFile } from 'child_process';
import { stat } from 'fs/promises';
import { join } from 'path';
import { countCommits, getRepoInfo, loadCommits, shortRef } from './gitService';
import type { RefSnapshot, RepoSnapshot } from './findings';

const READONLY_GIT_CONFIG = [
  '--no-pager',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.pager=cat',
  '-c',
  'diff.external=',
  '-c',
  'log.showSignature=false',
  '-c',
  'protocol.ext.allow=never',
];

const READONLY_ALLOWLIST = new Set(['rev-parse', 'for-each-ref', 'symbolic-ref']);

const STRIPPED_GIT_ENV_KEYS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
];

function execReadOnlyGit(cwd: string, args: string[], timeout = 30_000): Promise<string> {
  const subcommand = args[0];
  if (!subcommand || !READONLY_ALLOWLIST.has(subcommand)) {
    return Promise.reject(new Error(`Disallowed read-only git subcommand: ${String(subcommand)}`));
  }
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of STRIPPED_GIT_ENV_KEYS) delete env[key];
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_OPTIONAL_LOCKS = '0';
  env.GIT_PAGER = 'cat';
  env.GIT_NO_LAZY_FETCH = '1';

  return new Promise((resolve, reject) => {
    execFile(
      'git',
      [...READONLY_GIT_CONFIG, ...args],
      { cwd, maxBuffer: 32 * 1024 * 1024, timeout, windowsHide: true, env },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error((stderr || error.message || 'git command failed').trim()));
          return;
        }
        resolve(stdout);
      },
    );
  });
}

async function detectDefaultBranch(repoRoot: string): Promise<string | null> {
  try {
    const sym = (await execReadOnlyGit(repoRoot, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])).trim();
    if (sym) return sym.replace(/^origin\//, '');
  } catch {
    // Fall back to checking common default branch names below.
  }
  const refs = (await execReadOnlyGit(repoRoot, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])).split(
    '\n',
  );
  const set = new Set(refs.map((r) => r.trim()).filter(Boolean));
  if (set.has('main')) return 'main';
  if (set.has('master')) return 'master';
  if (set.has('develop')) return 'develop';
  return refs[0]?.trim() || null;
}

async function readFetchedAt(repoRoot: string): Promise<string | null> {
  try {
    const s = await stat(join(repoRoot, '.git', 'FETCH_HEAD'));
    return s.mtime.toISOString();
  } catch {
    return null;
  }
}

async function collectRefs(
  repoRoot: string,
  defaultBranch: string | null,
): Promise<{ refs: RefSnapshot[]; aheadBehindSupported: boolean }> {
  const baseFields = '%(refname)%09%(objectname)%09%(*objectname)%09%(committerdate:unix)%09%(upstream:track)';
  let raw = '';
  let aheadBehindSupported = false;

  if (defaultBranch) {
    try {
      raw = await execReadOnlyGit(repoRoot, [
        'for-each-ref',
        `--format=${baseFields}%09%(ahead-behind:${defaultBranch})`,
      ]);
      aheadBehindSupported = true;
    } catch {
      // Git < 2.41 does not support %(ahead-behind:<committish>).
      raw = await execReadOnlyGit(repoRoot, ['for-each-ref', `--format=${baseFields}`]);
    }
  } else {
    raw = await execReadOnlyGit(repoRoot, ['for-each-ref', `--format=${baseFields}`]);
  }

  const refs: RefSnapshot[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    const [refname, object, peeled, ctRaw, track, abRaw] = line.split('\t');
    const sha = (peeled || object || '').trim();
    const name = refname ? shortRef(refname) : null;
    if (!name || !sha) continue;
    const kind: RefSnapshot['kind'] = refname.startsWith('refs/remotes/')
      ? 'remote'
      : refname.startsWith('refs/tags/')
        ? 'tag'
        : 'local';
    const ct = Number(ctRaw);
    const entry: RefSnapshot = {
      name,
      kind,
      sha,
      committerDate: Number.isFinite(ct) ? ct * 1000 : 0,
      ...(track ? { track: track.trim() } : {}),
    };
    if (abRaw) {
      const [aheadStr, behindStr] = abRaw.trim().split(/\s+/);
      const ahead = Number(aheadStr);
      const behind = Number(behindStr);
      if (Number.isFinite(ahead) && Number.isFinite(behind)) {
        entry.ahead = ahead;
        entry.behind = behind;
      }
    }
    refs.push(entry);
  }
  return { refs, aheadBehindSupported };
}

export async function collectRepoSnapshot(repoPath: string, options: { limit?: number } = {}): Promise<RepoSnapshot> {
  const info = await getRepoInfo(repoPath);
  if (!info.isRepo) {
    throw new Error(`Not a git repository: ${repoPath}`);
  }
  const limit = Math.max(1, Math.min(10_000, options.limit ?? 2000));
  const [defaultBranch, shallowRaw, fetchedAt, commits, totalCommits] = await Promise.all([
    detectDefaultBranch(info.repoRoot),
    execReadOnlyGit(info.repoRoot, ['rev-parse', '--is-shallow-repository']).catch(() => 'false'),
    readFetchedAt(info.repoRoot),
    loadCommits(info.repoRoot, limit, 0),
    countCommits(info.repoRoot),
  ]);
  const { refs, aheadBehindSupported } = await collectRefs(info.repoRoot, defaultBranch);
  return {
    repoRoot: info.repoRoot,
    defaultBranch,
    branch: info.branch,
    commits,
    totalCommits,
    refs,
    shallow: shallowRaw.trim() === 'true',
    nowMs: Date.now(),
    fetchedAt,
    aheadBehindSupported,
  };
}
