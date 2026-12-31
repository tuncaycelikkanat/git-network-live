import { execForecastGit, mergeTrees, parseMerges, withIsolatedRepo } from './conflictForecast';
import { developRef, isProtectedOrRelease, type Integration, type RefSnapshot, type RepoSnapshot } from './findings';
import { GitError, type GitRunOptions } from './gitRunner';

const SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const MAX_LOCAL_BRANCHES = 50;
const MAX_REMOTE_BRANCHES = 20;
const MAX_CONCURRENT = 4;
/** It runs whenever the panel refreshes, so it must not keep a large repository busy. */
const BUDGET_MS = 3_000;
/** Older branches are most likely given up. */
export const ACTIVE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_FILES = 200;
const MAX_COMMITS_TO_TRY = 40;

const isActive = (ref: RefSnapshot, snapshot: RepoSnapshot) => snapshot.nowMs - ref.committerDate < ACTIVE_MS;

/**
 * Branches with work that is not merged, newest first: the local ones, and those on a remote that somebody still works
 * on. A remote copy of a local branch is the same work, so it is left out.
 */
export function openBranches(snapshot: RepoSnapshot): { local: RefSnapshot[]; remote: RefSnapshot[] } {
  const develop = developRef(snapshot);
  const isOpen = (ref: RefSnapshot, name: string) =>
    SHA_RE.test(ref.sha) &&
    ref.ahead !== 0 &&
    ref.sha !== snapshot.defaultSha &&
    ref.sha !== develop?.sha &&
    !isProtectedOrRelease(name, snapshot.defaultBranch);
  const newestFirst = (a: RefSnapshot, b: RefSnapshot) =>
    b.committerDate - a.committerDate || a.name.localeCompare(b.name);
  const locals = snapshot.refs.filter((ref) => ref.kind === 'local');
  const names = new Set(locals.map((ref) => ref.name));
  const shas = new Set(locals.map((ref) => ref.sha));
  const nameOnRemote = (ref: RefSnapshot) => ref.name.slice(ref.name.indexOf('/') + 1);
  return {
    local: locals.filter((ref) => isOpen(ref, ref.name)).sort(newestFirst),
    remote: snapshot.refs
      .filter((ref) => ref.kind === 'remote' && isActive(ref, snapshot) && isOpen(ref, nameOnRemote(ref)))
      .filter((ref) => !names.has(nameOnRemote(ref)) && !shas.has(ref.sha))
      .sort(newestFirst),
  };
}

type Run = (args: string[], env?: Record<string, string>, input?: string) => Promise<string>;

/** `open` means that merging the branch would still change something. */
type Answer = { commit?: string } | 'open' | null;

/**
 * Whether all changes of a branch are in `target`. That is so when merging it would change nothing. When later commits
 * changed the same lines again the merge conflicts instead, and then the same must hold for an earlier commit. A branch
 * that was reverted merges cleanly and brings its changes back, so it is not taken for finished.
 */
async function arrivedIn(
  target: string,
  branch: RefSnapshot,
  git: Run,
  merge: (ours: string, theirs: string) => ReturnType<typeof mergeTrees>,
): Promise<Answer> {
  const merged = await merge(target, branch.sha);
  const treeOf = async (sha: string) => (await git(['rev-parse', '--verify', `${sha}^{tree}`])).trim();
  const hasConflicts = merged.conflicts.size > 0;
  if (!hasConflicts && merged.tree !== (await treeOf(target))) return 'open';
  const base = (await git(['merge-base', target, branch.sha])).trim();
  const files = (
    await git(['diff-tree', '-r', '-z', '--name-only', '--no-renames', '--end-of-options', base, branch.sha])
  )
    .split('\0')
    .filter(Boolean);
  // A branch that changes nothing did not arrive anywhere.
  if (files.length === 0) return null;
  if (!hasConflicts) return {};
  if (files.length > MAX_FILES) return null;

  const log = await git([
    '--literal-pathspecs',
    'log',
    '--no-merges',
    '--format=%H %T %ct',
    `${base}..${target}`,
    '--',
    ...files,
  ]);
  const later = log
    .split('\n')
    .map((line) => line.split(' '))
    .filter(([, , date]) => Number(date) * 1000 >= branch.committerDate)
    .slice(-MAX_COMMITS_TO_TRY);
  if (later.length === 0) return null;
  const input = later.map(([sha]) => `${sha} ${branch.sha}\n`).join('');
  const args = ['merge-tree', '--write-tree', '--stdin', '--no-messages', '--name-only', '-z'];
  const tries = parseMerges(await git(args, { GIT_ATTR_SOURCE: target }, input));
  // The oldest one, which is where the changes arrived.
  for (let i = later.length - 1; i >= 0; i -= 1) {
    if (tries[i]?.conflicts.size === 0 && tries[i].tree === later[i][1]) return { commit: later[i][0] };
  }
  return null;
}

/** The answer never changes for the same commits, and the panel asks again after every refresh. */
const known = new Map<string, Answer>();
const MAX_KNOWN = 5_000;

/**
 * Adds which unmerged branches arrived in the default branch or develop in another way, such as a squash merge. Branches
 * for which git cannot tell, or not in time, are left out and count as unfinished.
 */
export async function withIntegration(snapshot: RepoSnapshot, git: GitRunOptions = {}): Promise<RepoSnapshot> {
  if (snapshot.integrated || snapshot.shallow) return snapshot;
  const targets: Array<{ into: Integration['into']; sha: string }> = [];
  if (snapshot.defaultSha && SHA_RE.test(snapshot.defaultSha))
    targets.push({ into: 'default', sha: snapshot.defaultSha });
  const develop = developRef(snapshot);
  if (develop && SHA_RE.test(develop.sha)) targets.push({ into: 'develop', sha: develop.sha });
  const { local, remote } = openBranches(snapshot);
  const branches = [...local.slice(0, MAX_LOCAL_BRANCHES), ...remote.slice(0, MAX_REMOTE_BRANCHES)];
  if (targets.length === 0 || branches.length === 0) return snapshot;

  const keyOf = (target: string, branch: string) => `${snapshot.repoRoot}\n${target}\n${branch}`;
  if (known.size > MAX_KNOWN) known.clear();
  const open = branches.filter((branch) => targets.some((target) => !known.has(keyOf(target.sha, branch.sha))));
  if (open.length > 0) {
    const deadline = Date.now() + BUDGET_MS;
    await withIsolatedRepo(snapshot.repoRoot, targets[0].sha.length === 64, git, async (dir, options) => {
      const inTime = (rest: GitRunOptions) => ({ ...rest, timeout: Math.max(1, deadline - Date.now()) });
      const run: Run = (args, env = {}, input) =>
        execForecastGit(dir, args, { ...inTime(options), input, env: { ...options.env, ...env } });
      let next = 0;
      const worker = async () => {
        while (next < open.length && Date.now() < deadline) {
          const branch = open[next++];
          for (const { sha } of targets) {
            const key = keyOf(sha, branch.sha);
            if (known.has(key)) continue;
            const arrived = await arrivedIn(sha, branch, run, (...parents) =>
              mergeTrees(dir, parents, inTime(options)),
            ).catch(
              // Too slow once is too slow after every refresh. Only a cancelled question is asked again.
              (error: unknown) => (error instanceof GitError && error.cause === 'cancelled' ? undefined : null),
            );
            if (arrived !== undefined) known.set(key, arrived);
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT, open.length) }, worker));
    }).catch(() => undefined);
  }
  const integrated = new Map<string, Integration>();
  const unfinished = new Set<string>();
  for (const branch of branches) {
    const answers = targets.map(({ into, sha }) => ({ into, answer: known.get(keyOf(sha, branch.sha)) }));
    // A target that still has the changes says more than one that only had them once.
    const arrived = answers.flatMap(({ into, answer }) => (answer && answer !== 'open' ? [{ into, answer }] : []));
    const best = arrived.find(({ answer }) => !answer.commit) ?? arrived[0];
    if (best)
      integrated.set(branch.sha, { into: best.into, ...best.answer, ...(arrived.length > 1 ? { inBoth: true } : {}) });
    else if (answers.some(({ answer }) => answer === 'open')) unfinished.add(branch.sha);
  }
  return { ...snapshot, integrated, unfinished };
}
