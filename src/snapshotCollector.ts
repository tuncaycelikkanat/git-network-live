import { execFile } from 'child_process';
import { stat } from 'fs/promises';
import { resolve } from 'path';
import { countCommits, getRepoInfo, loadCommits, shortRef } from './gitService';
import type { RefSnapshot, RepoSnapshot } from './findings';

const READONLY_GIT_CONFIG = [
  '--no-pager',
  '--no-replace-objects',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.pager=cat',
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'diff.external=',
  '-c',
  'i18n.logOutputEncoding=UTF-8',
  '-c',
  'log.showSignature=false',
  '-c',
  'protocol.ext.allow=never',
];

const READONLY_ALLOWLIST = new Set(['rev-parse', 'for-each-ref', 'symbolic-ref']);
const SHA_RE = /^[0-9a-f]{7,64}$/i;

function buildReadOnlyEnv(ceilingDir?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    const upper = key.toUpperCase();
    if (upper.startsWith('GIT_') || upper === 'SSH_ASKPASS') continue;
    env[key] = value;
  }
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_OPTIONAL_LOCKS = '0';
  env.GIT_PAGER = 'cat';
  env.GIT_NO_LAZY_FETCH = '1';
  env.LC_ALL = 'C';
  env.LC_MESSAGES = 'C';
  if (ceilingDir) env.GIT_CEILING_DIRECTORIES = ceilingDir;
  return env;
}

function execReadOnlyGit(cwd: string, args: string[], timeout = 30_000, ceilingDir?: string): Promise<string> {
  const subcommand = args[0];
  if (!subcommand || !READONLY_ALLOWLIST.has(subcommand)) {
    return Promise.reject(new Error(`Disallowed read-only git subcommand: ${String(subcommand)}`));
  }
  return new Promise((resolvePromise, reject) => {
    execFile(
      'git',
      [...READONLY_GIT_CONFIG, ...args],
      { cwd, maxBuffer: 32 * 1024 * 1024, timeout, windowsHide: true, env: buildReadOnlyEnv(ceilingDir) },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error((stderr || error.message || 'git command failed').trim()));
          return;
        }
        resolvePromise(stdout);
      },
    );
  });
}

async function resolveCommitSha(repoRoot: string, ref: string): Promise<string | null> {
  try {
    const out = (await execReadOnlyGit(repoRoot, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).trim();
    return SHA_RE.test(out) ? out : null;
  } catch {
    return null;
  }
}

async function detectDefaultBranch(repoRoot: string): Promise<{ name: string | null; sha: string | null }> {
  try {
    const sym = (await execReadOnlyGit(repoRoot, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])).trim();
    if (sym) {
      const shortName = sym.replace(/^origin\//, '');
      const localSha = await resolveCommitSha(repoRoot, `refs/heads/${shortName}`);
      if (localSha) return { name: shortName, sha: localSha };
      const remoteSha = await resolveCommitSha(repoRoot, `refs/remotes/${sym}`);
      if (remoteSha) return { name: shortName, sha: remoteSha };
    }
  } catch {
    // Fall back to checking local and remote branch names below.
  }

  const localRefs = (await execReadOnlyGit(repoRoot, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']))
    .split('\n')
    .map((r) => r.trim())
    .filter(Boolean);
  const localSet = new Set(localRefs);
  for (const candidate of ['main', 'master', 'develop']) {
    if (localSet.has(candidate)) {
      const sha = await resolveCommitSha(repoRoot, `refs/heads/${candidate}`);
      if (sha) return { name: candidate, sha };
    }
  }
  if (localRefs[0]) {
    const sha = await resolveCommitSha(repoRoot, `refs/heads/${localRefs[0]}`);
    if (sha) return { name: localRefs[0], sha };
  }

  // Detached-HEAD CI checkouts may have only remote-tracking refs (e.g. origin/main).
  for (const candidate of ['main', 'master', 'develop']) {
    const remoteSha = await resolveCommitSha(repoRoot, `refs/remotes/origin/${candidate}`);
    if (remoteSha) return { name: candidate, sha: remoteSha };
  }
  return { name: null, sha: null };
}

async function readFetchedAt(repoRoot: string): Promise<string | null> {
  try {
    const rel = (await execReadOnlyGit(repoRoot, ['rev-parse', '--git-path', 'FETCH_HEAD'])).trim();
    if (!rel) return null;
    const s = await stat(resolve(repoRoot, rel));
    return s.mtime.toISOString();
  } catch {
    return null;
  }
}

async function collectRefs(
  repoRoot: string,
  defaultSha: string | null,
): Promise<{ refs: RefSnapshot[]; aheadBehindSupported: boolean }> {
  const baseFields =
    '%(refname)%09%(objectname)%09%(*objectname)%09%(creatordate:unix)%09%(upstream:track)%09%(symref)';
  const refSpaces = ['refs/heads', 'refs/remotes', 'refs/tags'];
  let raw = '';
  let aheadBehindSupported = false;

  if (defaultSha && SHA_RE.test(defaultSha)) {
    try {
      raw = await execReadOnlyGit(repoRoot, [
        'for-each-ref',
        `--format=${baseFields}%09%(ahead-behind:${defaultSha})`,
        ...refSpaces,
      ]);
      aheadBehindSupported = true;
    } catch {
      // Git < 2.41 does not support %(ahead-behind:<committish>).
      raw = await execReadOnlyGit(repoRoot, ['for-each-ref', `--format=${baseFields}`, ...refSpaces]);
    }
  } else {
    raw = await execReadOnlyGit(repoRoot, ['for-each-ref', `--format=${baseFields}`, ...refSpaces]);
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
  options: { limit?: number; ceilingDir?: string } = {},
): Promise<RepoSnapshot> {
  const info = await getRepoInfo(repoPath);
  if (!info.isRepo) {
    throw new Error(`Not a git repository: ${repoPath}`);
  }
  const limit = Math.max(1, Math.min(10_000, options.limit ?? 2000));
  const [defaultInfo, shallowRaw, fetchedAt, commits, totalCommits] = await Promise.all([
    detectDefaultBranch(info.repoRoot),
    execReadOnlyGit(info.repoRoot, ['rev-parse', '--is-shallow-repository'], 30_000, options.ceilingDir).catch(
      () => 'false',
    ),
    readFetchedAt(info.repoRoot),
    loadCommits(info.repoRoot, limit, 0),
    countCommits(info.repoRoot),
  ]);
  const { refs, aheadBehindSupported } = await collectRefs(info.repoRoot, defaultInfo.sha);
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
