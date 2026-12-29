import { stat } from 'fs/promises';
import { resolve } from 'path';
import { countCommits, getRepoInfo, loadCommits, shortRef } from './gitService';
import { runGit, type GitRunOptions } from './gitRunner';
import type { RefSnapshot, RepoSnapshot } from './findings';

const READONLY_ALLOWLIST = new Set(['rev-parse', 'for-each-ref', 'symbolic-ref']);
const SHA_RE = /^[0-9a-f]{7,64}$/i;

type ReadOnlyGit = (...args: string[]) => Promise<string>;

function readOnlyGit(repoRoot: string, options: GitRunOptions): ReadOnlyGit {
  return (...args) => {
    if (!READONLY_ALLOWLIST.has(args[0])) {
      return Promise.reject(new Error(`Disallowed read-only git subcommand: ${String(args[0])}`));
    }
    return runGit('read', repoRoot, args, { timeout: 30_000, ...options });
  };
}

async function resolveCommitSha(git: ReadOnlyGit, ref: string): Promise<string | null> {
  try {
    const out = (await git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`)).trim();
    return SHA_RE.test(out) ? out : null;
  } catch {
    return null;
  }
}

async function detectDefaultBranch(git: ReadOnlyGit): Promise<{ name: string | null; sha: string | null }> {
  try {
    const sym = (await git('symbolic-ref', 'refs/remotes/origin/HEAD')).trim();
    if (sym) {
      const shortName = sym.replace(/^refs\/remotes\/origin\//, '');
      const localSha = await resolveCommitSha(git, `refs/heads/${shortName}`);
      if (localSha) return { name: shortName, sha: localSha };
      const remoteSha = await resolveCommitSha(git, sym);
      if (remoteSha) return { name: shortName, sha: remoteSha };
    }
  } catch {
    // Fall back to checking local and remote branch names below.
  }

  const localRefs = (await git('for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads'))
    .split('\n')
    .map((r) => r.trim())
    .filter(Boolean);
  const localSet = new Set(localRefs);
  for (const candidate of ['main', 'master', 'develop']) {
    if (localSet.has(candidate)) {
      const sha = await resolveCommitSha(git, `refs/heads/${candidate}`);
      if (sha) return { name: candidate, sha };
    }
  }
  if (localRefs[0]) {
    const sha = await resolveCommitSha(git, `refs/heads/${localRefs[0]}`);
    if (sha) return { name: localRefs[0], sha };
  }

  // Detached-HEAD CI checkouts may have only remote-tracking refs (e.g. origin/main).
  for (const candidate of ['main', 'master', 'develop']) {
    const remoteSha = await resolveCommitSha(git, `refs/remotes/origin/${candidate}`);
    if (remoteSha) return { name: candidate, sha: remoteSha };
  }
  return { name: null, sha: null };
}

async function readFetchedAt(git: ReadOnlyGit, repoRoot: string): Promise<string | null> {
  try {
    const rel = (await git('rev-parse', '--git-path', 'FETCH_HEAD')).trim();
    if (!rel) return null;
    const s = await stat(resolve(repoRoot, rel));
    return s.mtime.toISOString();
  } catch {
    return null;
  }
}

async function collectRefs(
  git: ReadOnlyGit,
  defaultSha: string | null,
): Promise<{ refs: RefSnapshot[]; aheadBehindSupported: boolean }> {
  const baseFields =
    '%(refname)%09%(objectname)%09%(*objectname)%09%(creatordate:unix)%09%(upstream:track)%09%(symref)';
  const refSpaces = ['refs/heads', 'refs/remotes', 'refs/tags'];
  let raw = '';
  let aheadBehindSupported = false;

  if (defaultSha && SHA_RE.test(defaultSha)) {
    try {
      raw = await git('for-each-ref', `--format=${baseFields}%09%(ahead-behind:${defaultSha})`, ...refSpaces);
      aheadBehindSupported = true;
    } catch {
      // Git < 2.41 does not support %(ahead-behind:<committish>).
      raw = await git('for-each-ref', `--format=${baseFields}`, ...refSpaces);
    }
  } else {
    raw = await git('for-each-ref', `--format=${baseFields}`, ...refSpaces);
  }

  const refs: RefSnapshot[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    const [refname, object, peeled, ctRaw, track, symref, abRaw] = line.split('\t');
    if (symref && symref.trim()) continue;
    const sha = (peeled || object || '').trim();
    const name = refname ? shortRef(refname) : null;
    if (!name || !SHA_RE.test(sha)) continue;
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
      committerDate: Number.isFinite(ct) && ct > 0 ? ct * 1000 : 0,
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

export async function collectRepoSnapshot(
  repoPath: string,
  options: { limit?: number; git?: GitRunOptions } = {},
): Promise<RepoSnapshot> {
  const info = await getRepoInfo(repoPath, options.git);
  if (!info.isRepo) {
    throw new Error(`Not a git repository: ${repoPath}`);
  }
  const git = readOnlyGit(info.repoRoot, options.git ?? {});
  const limit = Math.max(1, Math.min(10_000, options.limit ?? 2000));
  const [defaultInfo, shallowRaw, fetchedAt, commits, totalCommits] = await Promise.all([
    detectDefaultBranch(git),
    git('rev-parse', '--is-shallow-repository').catch(() => 'false'),
    readFetchedAt(git, info.repoRoot),
    loadCommits(info.repoRoot, limit, 0, options.git),
    countCommits(info.repoRoot, options.git),
  ]);
  const { refs, aheadBehindSupported } = await collectRefs(git, defaultInfo.sha);
  return {
    repoRoot: info.repoRoot,
    defaultBranch: defaultInfo.name,
    defaultSha: defaultInfo.sha,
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
